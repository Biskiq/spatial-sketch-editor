/**
 * SL1–SL3 stage-separated performance probe (research only).
 *
 * Run:
 *   npx vite-node -c apps/editor/perf/sl-family/vite.config.ts \
 *     apps/editor/perf/sl-family/probe.ts
 *
 * It measures, for each fixture family:
 *
 *  1. geometry preparation — cold and warm compile;
 *  2. Level/Plan intersection and assembly — `evaluateLayoutPlan`;
 *  3. the analytic Section, with `WorkObserver` spans splitting collection,
 *     membership, geometry, visibility (faces/clip/edges/suppress/occluders/
 *     classify) and finalization;
 *  4. the rendered-mesh alternative — `sectionMeshes` over fan-triangulated
 *     canonical faces, the SL2 path's algorithm class;
 *  5. picking — `withSectionPick` through a real Camera evaluation;
 *  6. presentation — `sectionPaperDrawing` + `createSectionSheetScene`, and
 *     `buildPaperPlan` for the Plan;
 *  7. invalidation — a 24-step Slice drag through the Section memo.
 *
 * Timings are medians of repeated runs after one warmup. Everything is
 * deterministic; the probe asserts only that each evaluation succeeded.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	createViewportCameraState,
	evaluateViewport,
	facePoseFromBounds,
	projectWorld,
	type InspectionPose,
	type ViewportEvaluation,
	type ViewportRect,
} from '@portfolio/camera-core/viewport';
import {
	compileWallFirstLayoutGeometry,
	compileWallFirstLayoutGeometryFresh,
	type CompiledLayoutGeometry,
} from '@portfolio/layout-core/geometry';
import { setWorkObserver, type WorkObserver } from '@portfolio/layout-core/kernel';
import {
	evaluateLayoutPlan,
	evaluateLayoutSection,
	type PlanEvaluation,
	type SectionEvaluation,
	type SectionParameters,
} from '@portfolio/layout-core/world';
import type {
	SectionFace,
	SectionSourceGeometry,
	SectionVec2,
} from '../../../../packages/layout-core/src/plan/section/types';
import { wallSectionGeometry } from '../../../../packages/layout-core/src/plan/section/wall-section';
import { regionSectionGeometry } from '../../../../packages/layout-core/src/plan/section/region-cut';
import { spaceSectionGeometry } from '../../../../packages/layout-core/src/plan/section/space-section';
import { objectSectionGeometry } from '../../../../packages/layout-core/src/plan/section/object-section';
import { createSectionFrame } from '../../../../packages/layout-core/src/plan/section/frame';
import { legJoinsByWall } from '../../../../packages/layout-core/src/wall/junction/joins';
import {
	buildOccluders,
	classifySectionEdges,
	clipSectionFace,
	featureEdges,
	suppressedFaceSegments,
} from '../../../../packages/layout-core/src/plan/section/visibility';
import type { SectionOccluder } from '../../../../packages/layout-core/src/plan/section/types';
import { classifySectionEdgesFast, classifyStats } from './variants/fast-classify';
import {
	classifySectionEdgesIndexed,
	occluderIndexStats,
} from './variants/indexed-classify';
import { bvhStats, classifySectionEdgesBvh } from './variants/bvh-classify';
import { createSectionPickIndex } from './variants/fast-pick';
import { PLAN_HIT_TOLERANCE_CSS_PX } from '$lib/authoring/layout/plan-pick-geometry';
import { buildPaperPlan } from '$lib/authoring/stage/paper-plan';
import { paperMarkSet } from '$lib/authoring/stage/paper-marks';
import { sectionPaperDrawing } from '$lib/authoring/stage/section/paper-section';
import { createSectionSheetScene } from '$lib/authoring/stage/section/section-sheet-scene';
import {
	sectionFaceOf,
	sectionFrameOf,
	sectionWorldPoint,
} from '$lib/authoring/stage/section/section-frame';
import { withSectionPick } from '$lib/authoring/stage/section/section-pick';
import {
	createSectionEvaluator,
} from '$lib/authoring/stage/section/section-evaluation';
import type { PresentedSection } from '$lib/authoring/stage/section/section-resolved';
import type { StageAdapterContext, StagePickQuery } from '$lib/authoring/stage/stage-facade';
import {
	sectionMeshes,
	type SectionInput,
} from '$lib/authoring/stage/slice/mesh-plane-section';
import { slFixtures, type SlFixture } from './fixtures';

const RECT: ViewportRect = { left: 0, top: 0, width: 1440, height: 900, devicePixelRatio: 1 };
const GEN = { generationId: 'gen-sl-perf' };
const RUNS = 7;
const WARMUP = 2;

type Instrument = {
	counts: Record<string, number>;
	spans: Record<string, number>;
};

function newInstrument(): Instrument {
	return { counts: {}, spans: {} };
}

function observerFor(instrument: Instrument): WorkObserver {
	return {
		span(name, durationMs) {
			instrument.spans[name] = (instrument.spans[name] ?? 0) + durationMs;
		},
		count(name, amount) {
			instrument.counts[name] = (instrument.counts[name] ?? 0) + amount;
		},
	};
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((left, right) => left - right);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0
		? (sorted[middle - 1]! + sorted[middle]!) / 2
		: sorted[middle]!;
}

type Timed<T> = {
	readonly value: T;
	readonly ms: number;
	readonly minMs: number;
	readonly maxMs: number;
	readonly counts: Record<string, number>;
	readonly spans: Record<string, number>;
};

function time<T>(
	fn: (instrument: Instrument) => T,
	{ runs = RUNS, warmup = WARMUP } = {},
): Timed<T> {
	let value!: T;
	for (let index = 0; index < warmup; index += 1) value = fn(newInstrument());
	const samples: number[] = [];
	const counts: Record<string, number> = {};
	const spans: Record<string, number> = {};
	for (let index = 0; index < runs; index += 1) {
		const instrument = newInstrument();
		const observer = observerFor(instrument);
		setWorkObserver(observer);
		const begin = performance.now();
		try {
			value = fn(instrument);
		} finally {
			const elapsed = performance.now() - begin;
			setWorkObserver(null);
			samples.push(elapsed);
			for (const [name, amount] of Object.entries(instrument.counts)) {
				counts[name] = (counts[name] ?? 0) + amount / runs;
			}
			for (const [name, amount] of Object.entries(instrument.spans)) {
				spans[name] = (spans[name] ?? 0) + amount / runs;
			}
		}
	}
	return {
		value,
		ms: median(samples),
		minMs: Math.min(...samples),
		maxMs: Math.max(...samples),
		counts,
		spans,
	};
}

/** Fan-triangulate one source's canonical faces into an SL2 mesh input. */
function meshInputOf(geometry: SectionSourceGeometry): SectionInput {
	const positions: number[] = [];
	const index: number[] = [];
	for (const face of geometry.faces) {
		const base = positions.length / 3;
		for (const vertex of face.vertices) positions.push(vertex[0], vertex[1], vertex[2]);
		for (let at = 1; at + 1 < face.vertices.length; at += 1) {
			index.push(base, base + at, base + at + 1);
		}
	}
	return {
		identity: geometry.sourceId,
		group: geometry.sourceId,
		positions,
		index,
	};
}

function sheetCamera(parameters: SectionParameters, vMax: number): ViewportEvaluation {
	const frame = sectionFrameOf(parameters);
	const points = [
		sectionWorldPoint(frame, -parameters.halfLength, 0),
		sectionWorldPoint(frame, parameters.halfLength, 0),
		sectionWorldPoint(frame, parameters.halfLength, vMax),
		sectionWorldPoint(frame, -parameters.halfLength, vMax),
	];
	const min = [0, 1, 2].map((axis) => Math.min(...points.map((point) => point[axis]!))) as [
		number,
		number,
		number,
	];
	const max = [0, 1, 2].map((axis) => Math.max(...points.map((point) => point[axis]!))) as [
		number,
		number,
		number,
	];
	const pose: InspectionPose | null = facePoseFromBounds({
		bounds: { min, max },
		look: [-parameters.normal[0], 0, -parameters.normal[1]],
		rect: RECT,
	});
	if (pose === null) throw new Error('camera-core refused the sheet frame');
	const state = createViewportCameraState({
		outputId: 'output-sl-perf',
		sessionEpoch: 'session-sl-perf',
		sourceRevision: 'content-sl-perf',
		reading: '3d',
		pose,
		sceneRadiusMeters: Math.max(10, parameters.halfLength * 2),
	});
	const result = evaluateViewport(state, RECT, 0, 1);
	if (result.kind !== 'evaluated') throw new Error(result.reason);
	return result.evaluation;
}

function cssOf(
	world: readonly [number, number, number],
	evaluation: ViewportEvaluation,
): readonly [number, number] {
	const projected = projectWorld(world, evaluation, evaluation.token);
	if (projected.kind !== 'projected') throw new Error(JSON.stringify(projected));
	return [projected.css[0] - RECT.left, projected.css[1] - RECT.top];
}

function presentedOf(
	evaluation: SectionEvaluation,
): { section: PresentedSection; camera: ViewportEvaluation } {
	const frame = sectionFrameOf(evaluation.parameters);
	const vMax = Math.max(3, (evaluation.bounds?.vMax ?? 3) + 0.5);
	const face = sectionFaceOf(evaluation.parameters, { min: 0, max: vMax });
	const camera = sheetCamera(evaluation.parameters, vMax);
	const css = [
		[face.uMin, face.vMin],
		[face.uMax, face.vMin],
		[face.uMax, face.vMax],
		[face.uMin, face.vMax],
	] as const;
	return {
		section: {
			evaluation,
			frame,
			face,
			css: css.map(([u, v]) => cssOf(sectionWorldPoint(frame, u, v), camera)),
			xrayIds: new Set(),
		},
		camera,
	};
}

function pickQuery(
	section: PresentedSection,
	camera: ViewportEvaluation,
	u: number,
	v: number,
	purpose: 'select' | 'hover',
): StagePickQuery {
	return {
		evaluationId: 'eval-sl-perf',
		css: cssOf(sectionWorldPoint(section.frame, u, v), camera),
		purpose,
		tool: null,
		coarse: false,
	};
}

const contextOf = (camera: ViewportEvaluation) =>
	({ evaluation: camera, snapshot: null }) as unknown as Pick<
		StageAdapterContext,
		'evaluation' | 'snapshot'
	>;

/**
 * Rebuild the visibility inputs the evaluator builds, for the classifier A/B.
 * Both classifiers then consume exactly the same edges and occluders.
 */
export function visibilityDetails(
	compiled: CompiledLayoutGeometry,
	evaluation: SectionEvaluation,
	cut: SectionParameters,
): {
	faces: SectionFace[];
	suppressed: ReturnType<typeof suppressedFaceSegments>;
	clipped: ReturnType<typeof clipSectionFace>;
	edges: ReturnType<typeof featureEdges>;
	occluders: SectionOccluder[];
	cutPolygons: SectionVec2[][];
} {
	const frame = createSectionFrame(cut);
	const includedIds = new Set(
		evaluation.membership.filter((row) => row.reason === 'included').map((row) => row.sourceId),
	);
	const records = sectionGeometryOf(compiled, cut).filter((record) =>
		includedIds.has(record.sourceId),
	);
	const faces = records.flatMap((record) => record.faces);
	const suppressed = suppressedFaceSegments(faces, frame);
	const clipped = faces.flatMap((face) => clipSectionFace(face, frame));
	const edges = featureEdges(clipped, suppressed);
	const cutPolygons = records
		.filter((record) => record.sourceKind !== 'room-floor')
		.flatMap((record) => record.cut)
		.filter((fragment) => fragment.role !== 'space' && fragment.geometry.kind === 'polygon')
		.map((fragment) => (fragment.geometry as { polygon: readonly (readonly [number, number])[] }).polygon);
	const occluders = buildOccluders(clipped, cutPolygons, frame);
	return { faces, suppressed, clipped, edges, occluders, cutPolygons };
}

export function visibilityInputs(
	compiled: CompiledLayoutGeometry,
	evaluation: SectionEvaluation,
	cut: SectionParameters,
): { edges: ReturnType<typeof featureEdges>; occluders: SectionOccluder[] } {
	const details = visibilityDetails(compiled, evaluation, cut);
	return { edges: details.edges, occluders: details.occluders };
}

function serializePieces(pieces: readonly { edge: { sourceId: string; role: string }; start: readonly number[]; end: readonly number[]; near: number; far: number }[]): string {
	return pieces
		.map(
			(piece) =>
				`${piece.edge.sourceId}|${piece.edge.role}|${piece.start.map((value) => value.toFixed(9)).join(',')}|${piece.end.map((value) => value.toFixed(9)).join(',')}|${piece.near.toFixed(9)}|${piece.far.toFixed(9)}`,
		)
		.sort()
		.join('\n');
}

type PrototypeReport = {
	readonly classifyShippedMs: number;
	readonly classifyFastMs: number;
	readonly classifyParity: boolean;
	readonly edges: number;
	readonly occluders: number;
	readonly pickShippedMs: number;
	readonly pickFastMs: number;
	readonly pickParity: boolean;
	readonly pickPoints: number;
	readonly pickIndexCells: number;
	readonly classifyVertices: number;
	readonly classifyIntervals: number;
	readonly classifyIndexedMs: number;
	readonly classifyIndexedParity: boolean;
	readonly classifyBvhMs: number;
	readonly classifyBvhParity: boolean;
	readonly bvhNodes: number;
	readonly bvhVisits: number;
	readonly bvhAborts: number;
	readonly bvhRectTests: number;
	readonly bvhPolygonTests: number;
	readonly bvhSubtractMs: number;
	readonly dragSourcesAdded: number;
	readonly dragSourcesRemoved: number;
	readonly dragFragmentsChanged: number;
	readonly occluderCells: number;
	readonly occluderSpills: number;
	readonly occluderCandidates: number;
	readonly occluderVisits: number;
	readonly occluderDepthLayers: number;
	readonly piecesBeforeDedupe: number;
	readonly paperOpeningLookupMs: number;
	readonly piecesEmitted: number;
	readonly wallsCrossed: number;
	readonly wallsInSlab: number;
};

type FixtureReport = {
	readonly name: string;
	readonly note: string;
	readonly sizes: Record<string, number>;
	readonly stages: Record<string, number>;
	readonly counts: Record<string, number>;
	readonly spans: Record<string, number>;
	readonly invalidation: { dragSteps: number; dragMs: number; hits: number; misses: number; repeatMs: number };
	readonly prototypes: PrototypeReport;
};

/**
 * Hotspot isolation: build the visibility inputs once and run only the
 * classifier, so a CPU profile names the real per-pair cost.
 */
function classifyOnly(fixture: SlFixture): void {
	const compiled = compileWallFirstLayoutGeometryFresh(fixture.document).geometry;
	const result = evaluateLayoutSection(compiled, fixture.cut, GEN);
	if (result.kind !== 'evaluated') throw new Error('refused');
	const inputs = visibilityInputs(compiled, result.section, fixture.cut);
	const frame = createSectionFrame(fixture.cut);
	for (let index = 0; index < 5; index += 1) {
		classifySectionEdges(inputs.edges, inputs.occluders, frame);
		classifySectionEdgesIndexed(inputs.edges, inputs.occluders, frame);
	}
	const runs = 25;
	const begin = performance.now();
	for (let index = 0; index < runs; index += 1) {
		classifySectionEdges(inputs.edges, inputs.occluders, frame);
	}
	const shipped = (performance.now() - begin) / runs;
	const indexedBegin = performance.now();
	for (let index = 0; index < runs; index += 1) {
		classifySectionEdgesIndexed(inputs.edges, inputs.occluders, frame);
	}
	const indexed = (performance.now() - indexedBegin) / runs;
	console.log(
		`classify-only ${fixture.name}: shipped ${shipped.toFixed(2)} ms, indexed ${indexed.toFixed(2)} ms, edges=${inputs.edges.length}, occluders=${inputs.occluders.length}, depthLayers=${occluderIndexStats().depthLayers}, cells=${occluderIndexStats().cells}, candidates=${occluderIndexStats().candidates}`,
	);
}

function probeFixture(fixture: SlFixture): FixtureReport {
	const cold = time(() => compileWallFirstLayoutGeometryFresh(fixture.document), { runs: 5 });
	const compiled: CompiledLayoutGeometry = cold.value.geometry;
	if (cold.value.issues.some((issue) => issue.severity !== 'warning')) {
		throw new Error(`${fixture.name}: compile issues ${JSON.stringify(cold.value.issues)}`);
	}
	const warm = time(() => compileWallFirstLayoutGeometry(fixture.document), { runs: 5 });

	const plan = time(() =>
		evaluateLayoutPlan(
			compiled,
			{
				cutHeightMeters: 1.2,
				depthMeters: 100,
				lateralSpanHalfWidthMeters: null,
				sourceKindFilter: null,
				reveal: [],
			},
			{ generationId: GEN.generationId, target: fixture.cut.origin, datumMeters: 0 },
		),
	);
	if (plan.value.kind !== 'evaluated') throw new Error(`${fixture.name}: plan refused`);
	const planEvaluation = plan.value.plan;

	const section = time((instrument) => {
		const result = evaluateLayoutSection(compiled, fixture.cut, GEN, observerFor(instrument));
		if (result.kind !== 'evaluated') throw new Error(`${fixture.name}: section refused`);
		return result.section;
	});
	const evaluation = section.value;

	// The SL2 alternative: the same canonical faces, as triangles, sectioned by
	// the same plane. This is the rendered-mesh algorithm class.
	const meshTiming = time(() => {
		const geometry = sectionGeometryOf(compiled, fixture.cut);
		const normal = fixture.cut.normal;
		const constant =
			(fixture.cut.origin[0] * normal[0] + fixture.cut.origin[1] * normal[1]) * -1 + 1e-4;
		return sectionMeshes(geometry.map(meshInputOf), {
			normal: [normal[0], 0, normal[1]],
			constant,
			sectionOffsetMeters: 0,
		});
	}, { runs: 5 });

	const presented = presentedOf(evaluation);
	const pickPoints = evaluation.fragments
		.filter((fragment) => fragment.geometry.kind === 'polygon')
		.slice(0, 40)
		.map((fragment) => {
			const polygon = fragment.geometry.kind === 'polygon' ? fragment.geometry.polygon : [];
			let u = 0;
			let v = 0;
			for (const point of polygon) {
				u += point[0];
				v += point[1];
			}
			return [u / Math.max(1, polygon.length), v / Math.max(1, polygon.length)] as const;
		});
	const pickup = withSectionPick(() => null, () => presented.section);
	const pick = time(
		() => {
			let hits = 0;
			for (const [u, v] of pickPoints) {
				const hit = pickup(pickQuery(presented.section, presented.camera, u, v, 'hover'), contextOf(presented.camera));
				if (hit !== null) hits += 1;
			}
			return hits;
		},
		{ runs: 9, warmup: 3 },
	);

	// --- prototype A/B: allocation-free classifier -------------------------
	const frame = createSectionFrame(fixture.cut);
	const inputs = visibilityInputs(compiled, evaluation, fixture.cut);
	const shippedClassify = time(
		() => classifySectionEdges(inputs.edges, inputs.occluders, frame),
		{ runs: 5, warmup: 1 },
	);
	const fastClassify = time(
		() => classifySectionEdgesFast(inputs.edges, inputs.occluders, frame),
		{ runs: 5, warmup: 1 },
	);
	const classifyParity =
		serializePieces(shippedClassify.value.projected) === serializePieces(fastClassify.value.projected) &&
		serializePieces(shippedClassify.value.hidden) === serializePieces(fastClassify.value.hidden);
	const indexedClassify = time(
		() => classifySectionEdgesIndexed(inputs.edges, inputs.occluders, frame),
		{ runs: 5, warmup: 1 },
	);
	const indexedParity =
		serializePieces(shippedClassify.value.projected) === serializePieces(indexedClassify.value.projected) &&
		serializePieces(shippedClassify.value.hidden) === serializePieces(indexedClassify.value.hidden);
	const occluderStats = occluderIndexStats();
	const bvhClassify = time(
		() => classifySectionEdgesBvh(inputs.edges, inputs.occluders, frame),
		{ runs: 5, warmup: 1 },
	);
	const bvhParity =
		serializePieces(shippedClassify.value.projected) === serializePieces(bvhClassify.value.projected) &&
		serializePieces(shippedClassify.value.hidden) === serializePieces(bvhClassify.value.hidden);
	const bvh = bvhStats();

	// --- prototype A/B: indexed pick ---------------------------------------
	const pieceCount =
		shippedClassify.value.projected.length + shippedClassify.value.hidden.length;
	const frameOfSheet = presented.section.frame;
	const unitFrom = cssOf(sectionWorldPoint(frameOfSheet, 0, 0), presented.camera);
	const unitTo = cssOf(sectionWorldPoint(frameOfSheet, 1, 0), presented.camera);
	const metresPerCssPx = 1 / Math.max(1e-9, Math.hypot(unitTo[0] - unitFrom[0], unitTo[1] - unitFrom[1]));
	const pickIndex = createSectionPickIndex(evaluation, new Set(), metresPerCssPx);
	const projectLocal = (local: readonly [number, number]): readonly [number, number] | null =>
		cssOf(sectionWorldPoint(frameOfSheet, local[0], local[1]), presented.camera);
	const fastPick = time(
		() => {
			let hits = 0;
			for (const [u, v] of pickPoints) {
				const css = cssOf(sectionWorldPoint(frameOfSheet, u, v), presented.camera);
				const fragment = pickIndex.query(css, [u, v], PLAN_HIT_TOLERANCE_CSS_PX, projectLocal);
				if (fragment !== null) hits += 1;
			}
			return hits;
		},
		{ runs: 9, warmup: 3 },
	);
	let pickParity = true;
	for (const [u, v] of pickPoints) {
		const css = cssOf(sectionWorldPoint(frameOfSheet, u, v), presented.camera);
		const shipped = pickup(
			{ evaluationId: 'eval-sl-perf', css, purpose: 'hover', tool: null, coarse: false },
			contextOf(presented.camera),
		);
		const fast = pickIndex.query(css, [u, v], PLAN_HIT_TOLERANCE_CSS_PX, projectLocal);
		if ((shipped?.hit.sourceId ?? null) !== (fast?.ref.sourceId ?? null)) pickParity = false;
	}

	const paper = time(() => sectionPaperDrawing(evaluation, new Set()), { runs: 7 });
	const sheet = time(() => {
		const drawing = sectionPaperDrawing(evaluation, new Set());
		const resources = createSectionSheetScene({
			drawing,
			marks: paperMarkSet(drawing, null, null),
			frame: presented.section.frame,
			face: presented.section.face,
			width: RECT.width,
			height: RECT.height,
		});
		try {
			return resources.group.children.length;
		} finally {
			resources.dispose();
		}
	}, { runs: 5 });

	const planPaper = time(
		() => buildPaperPlan(planEvaluation as PlanEvaluation, compiled, { footprints: [] }, {}),
		{ runs: 5 },
	);
	// The Plan builder resolves each Opening fragment's host with
	// `compiled.walls.flatMap(...)` inside the fragment loop. This isolates that
	// lookup: the shipped scan versus an id map built once.
	const openingFragments = planEvaluation.fragments.filter(
		(fragment) => fragment.ref.sourceKind === 'opening',
	);
	const paperLookup = time(
		() => {
			let found = 0;
			for (const fragment of openingFragments) {
				const hit = compiled.walls.flatMap((wall) =>
					wall.openings
						.filter((candidate) => candidate.openingId === fragment.ref.sourceId)
						.map((candidate) => ({ opening: candidate, wall })),
				)[0];
				if (hit !== undefined) found += 1;
			}
			return found;
		},
		{ runs: 5 },
	);

	// Invalidation: a Slice drag moves the cut 5 mm per step.
	const dragSteps = 24;
	const evaluator = createSectionEvaluator();
	evaluator.evaluate({ geometry: compiled, generationId: GEN.generationId, parameters: fixture.cut });
	const dragBegin = performance.now();
	for (let step = 1; step <= dragSteps; step += 1) {
		const moved: SectionParameters = {
			...fixture.cut,
			origin: [
				fixture.cut.origin[0] + fixture.cut.normal[0] * 0.005 * step,
				fixture.cut.origin[1] + fixture.cut.normal[1] * 0.005 * step,
			],
		};
		evaluator.evaluate({ geometry: compiled, generationId: GEN.generationId, parameters: moved });
	}
	const dragMs = (performance.now() - dragBegin) / dragSteps;
	const repeatBegin = performance.now();
	for (let step = 0; step < 50; step += 1) {
		evaluator.evaluate({ geometry: compiled, generationId: GEN.generationId, parameters: fixture.cut });
	}
	const repeatMs = (performance.now() - repeatBegin) / 50;

	// Incremental-drag census: how much actually changes between two 5 mm cuts?
	const movedCut: SectionParameters = {
		...fixture.cut,
		origin: [
			fixture.cut.origin[0] + fixture.cut.normal[0] * 0.005,
			fixture.cut.origin[1] + fixture.cut.normal[1] * 0.005,
		],
	};
	const movedResult = evaluateLayoutSection(compiled, movedCut, GEN);
	if (movedResult.kind !== 'evaluated') throw new Error(`${fixture.name}: moved cut refused`);
	const includedOf = (membership: typeof evaluation.membership): Set<string> =>
		new Set(membership.filter((row) => row.reason === 'included').map((row) => row.sourceId));
	const startIds = includedOf(evaluation.membership);
	const movedIds = includedOf(movedResult.section.membership);
	const signatureOf = (fragments: typeof evaluation.fragments): Set<string> =>
		new Set(
			fragments.map(
				(fragment) =>
					`${fragment.ref.sourceId}|${fragment.role}|${fragment.membership}|${JSON.stringify(fragment.geometry)}`,
			),
		);
	const startSignatures = signatureOf(evaluation.fragments);
	const movedSignatures = signatureOf(movedResult.section.fragments);
	let fragmentsChanged = 0;
	for (const signature of startSignatures) if (!movedSignatures.has(signature)) fragmentsChanged += 1;
	for (const signature of movedSignatures) if (!startSignatures.has(signature)) fragmentsChanged += 1;

	const fragmentCount = evaluation.fragments.length;
	const occluderCount = section.counts['section:occlusion-pair'] ?? 0;
	return {
		name: fixture.name,
		note: fixture.note,
		sizes: {
			junctions: compiled.junctions?.length ?? 0,
			walls: compiled.walls.length,
			openings: compiled.walls.reduce((sum, wall) => sum + wall.openings.length, 0),
			rooms: compiled.rooms.length,
			regions: compiled.regions.length,
			compileMs: cold.ms,
			warmCompileMs: warm.ms,
			planMs: plan.ms,
			planFragments: planEvaluation.fragments.length,
			sectionMs: section.ms,
			sectionFragments: fragmentCount,
			sectionFaces: section.counts['section:face'] ?? 0,
			sectionSources: section.counts['section:source'] ?? 0,
			sectionWalls: section.counts['section:wall'] ?? 0,
			occlusionPairs: occluderCount,
		},
		stages: {
			compile: round(cold.ms),
			compileWarm: round(warm.ms),
			plan: round(plan.ms),
			section: round(section.ms),
			sectionCollect: round(section.spans['section:collect'] ?? 0),
			sectionMeasure: round(section.spans['section:measure'] ?? 0),
			sectionGeometry: round(section.spans['section:geometry'] ?? 0),
			sectionVisibility: round(section.spans['section:visibility'] ?? 0),
			sectionFaces: round(section.spans['section:visibility-faces'] ?? 0),
			sectionClip: round(section.spans['section:visibility-clip'] ?? 0),
			sectionEdges: round(section.spans['section:visibility-edges'] ?? 0),
			sectionOccluders: round(section.spans['section:visibility-occluders'] ?? 0),
			sectionClassify: round(section.spans['section:visibility-classify'] ?? 0),
			sectionFinalize: round(section.spans['section:finalize'] ?? 0),
			meshSection: round(meshTiming.ms),
			sectionPaper: round(paper.ms),
			sectionSheetScene: round(sheet.ms),
			planPaper: round(planPaper.ms),
			pick40: round(pick.ms),
			pickPerPointer: round((pick.ms * 1000) / Math.max(1, pickPoints.length)),
			fastPickPerPointer: round((fastPick.ms * 1000) / Math.max(1, pickPoints.length)),
			classifyShipped: round(shippedClassify.ms),
			classifyFast: round(fastClassify.ms),
			classifyIndexed: round(indexedClassify.ms),
			classifyBvh: round(bvhClassify.ms),
			dragStep: round(dragMs),
			memoHit: round((repeatMs * 1000)),
		},
		counts: {
			sources: section.counts['section:source'] ?? 0,
			sourceCandidates: section.counts['section:source-candidate'] ?? 0,
			faces: section.counts['section:face'] ?? 0,
			featureCandidates: section.counts['section:feature-candidate'] ?? 0,
			edges: section.counts['section:edge'] ?? 0,
			occlusionPairs: section.counts['section:occlusion-pair'] ?? 0,
			occlusionTests: section.counts['section:occlusion-test'] ?? 0,
			overlapCompares: section.counts['section:overlap-compare'] ?? 0,
			suppressionCompares: section.counts['section:suppression-compare'] ?? 0,
			planFragments: planEvaluation.fragments.length,
			sectionFragments: fragmentCount,
			sectionPaperLines: paper.value.lines.length,
			sectionPaperFills: paper.value.fills.length,
			planPaperLines: planPaper.value.lines.length,
			planPaperFills: planPaper.value.fills.length,
			meshLoops: meshTiming.value.groups.reduce((sum, group) => sum + group.loops.length, 0),
			meshIssues: meshTiming.value.issues.length,
			pickHits: pick.value,
		},
		spans: Object.fromEntries(
			Object.entries(section.spans)
				.sort((left, right) => right[1] - left[1])
				.slice(0, 8)
				.map(([name, ms]) => [name, round(ms)]),
		),
		invalidation: {
			dragSteps,
			dragMs: round(dragMs * 1000),
			hits: evaluator.stats().hits,
			misses: evaluator.stats().misses,
			repeatMs: round(repeatMs * 1000),
		},
		prototypes: {
			classifyShippedMs: round(shippedClassify.ms),
			classifyFastMs: round(fastClassify.ms),
			classifyParity,
			edges: inputs.edges.length,
			occluders: inputs.occluders.length,
			pickShippedMs: round(pick.ms),
			pickFastMs: round(fastPick.ms),
			pickParity,
			pickPoints: pickPoints.length,
			pickIndexCells: pickIndex.cells,
			classifyVertices: classifyStats.vertices,
			classifyIntervals: classifyStats.intervals,
			classifyIndexedMs: round(indexedClassify.ms),
			classifyIndexedParity: indexedParity,
			classifyBvhMs: round(bvhClassify.ms),
			classifyBvhParity: bvhParity,
			bvhNodes: bvh.nodes,
			bvhVisits: bvh.visits,
			bvhAborts: bvh.aborts,
			bvhRectTests: bvh.rectTests,
			bvhPolygonTests: bvh.polygonTests,
			bvhSubtractMs: round(bvh.subtractMs),
			dragSourcesAdded: [...movedIds].filter((id) => !startIds.has(id)).length,
			dragSourcesRemoved: [...startIds].filter((id) => !movedIds.has(id)).length,
			dragFragmentsChanged: fragmentsChanged,
			piecesBeforeDedupe: pieceCount,
			paperOpeningLookupMs: round(paperLookup.ms),
			occluderCells: occluderStats.cells,
			occluderSpills: occluderStats.spills,
			occluderCandidates: occluderStats.candidates,
			occluderVisits: occluderStats.visited,
			occluderDepthLayers: occluderStats.depthLayers,
			piecesEmitted: occluderStats.emitted,
			wallsCrossed: evaluation.membership.filter(
				(row) =>
					row.sourceKind === 'wall' &&
					row.depthRange !== null &&
					row.depthRange.near <= 0.0001 && row.depthRange.far >= 0.0001,
			).length,
			wallsInSlab: evaluation.membership.filter(
				(row) => row.sourceKind === 'wall' && row.reason === 'included',
			).length,
		},
	};
}

function round(value: number): number {
	return Math.round(value * 1000) / 1000;
}

// The evaluator does not expose its intermediate records; the mesh comparison
// rebuilds them through the same Wall/Region/Opening readers the evaluator uses.
function sectionGeometryOf(
	compiled: CompiledLayoutGeometry,
	parameters: SectionParameters,
): SectionSourceGeometry[] {
	const frame = createSectionFrame(parameters);
	const joins = legJoinsByWall(compiled.junctions);
	const floors = new Map(compiled.floors.map((floor) => [floor.floorId, floor.elevation]));
	const records: SectionSourceGeometry[] = [];
	for (const wall of compiled.walls) {
		records.push(
			...wallSectionGeometry({
				wall,
				ends: joins.get(wall.wallId),
				floorElevation: floors.get(wall.floorId) ?? 0,
				frame,
				generationId: GEN.generationId,
			}),
		);
	}
	for (const region of compiled.regions) {
		records.push(regionSectionGeometry(region, frame, GEN.generationId));
	}
	for (const room of compiled.rooms) {
		records.push(spaceSectionGeometry(room, frame, GEN.generationId));
	}
	for (const object of compiled.objects) {
		records.push(objectSectionGeometry(object, frame, GEN.generationId));
	}
	return records;
}

function table(rows: readonly Record<string, string | number>[], columns: readonly string[]): string {
	const header = `| ${columns.join(' | ')} |`;
	const rule = `| ${columns.map(() => '---').join(' | ')} |`;
	const body = rows
		.map((row) => `| ${columns.map((column) => String(row[column] ?? '')).join(' | ')} |`)
		.join('\n');
	return `${header}\n${rule}\n${body}`;
}

function main(): void {
	const only = process.env.SL_FIXTURE;
	const fixtures = slFixtures().filter((fixture) => !only || fixture.name === only);
	if (process.env.SL_MODE === 'classify') {
		for (const fixture of fixtures) classifyOnly(fixture);
		return;
	}
	const reports: FixtureReport[] = [];
	for (const fixture of fixtures) {
		const report = probeFixture(fixture);
		reports.push(report);
		console.log(`\n### ${report.name} — ${report.note}`);
		console.log(
			table(
				[
					{ stage: 'compile (cold)', ms: report.stages.compile },
					{ stage: 'compile (cached)', ms: report.stages.compileWarm },
					{ stage: 'Plan (level cut)', ms: report.stages.plan },
					{ stage: 'Section total', ms: report.stages.section },
					{ stage: '  collect sources', ms: report.stages.sectionCollect },
					{ stage: '  measure membership', ms: report.stages.sectionMeasure },
					{ stage: '  source geometry', ms: report.stages.sectionGeometry },
					{ stage: '  visibility', ms: report.stages.sectionVisibility },
					{ stage: '    faces', ms: report.stages.sectionFaces },
					{ stage: '    slab clip', ms: report.stages.sectionClip },
					{ stage: '    feature edges', ms: report.stages.sectionEdges },
					{ stage: '    occluders', ms: report.stages.sectionOccluders },
					{ stage: '    classify', ms: report.stages.sectionClassify },
					{ stage: '  finalize', ms: report.stages.sectionFinalize },
					{ stage: 'mesh section (SL2 class)', ms: report.stages.meshSection },
					{ stage: 'Section Paper drawing', ms: report.stages.sectionPaper },
					{ stage: 'Section sheet scene', ms: report.stages.sectionSheetScene },
					{ stage: 'Plan Paper drawing', ms: report.stages.planPaper },
					{ stage: `pick ${report.counts.pickHits}/40 hits`, ms: report.stages.pick40 },
					{ stage: 'per pointer pick (µs)', ms: report.stages.pickPerPointer },
					{ stage: '  indexed pick (µs)', ms: report.stages.fastPickPerPointer },
					{ stage: 'classify (shipped)', ms: report.stages.classifyShipped },
					{ stage: 'classify (allocation-free)', ms: report.stages.classifyFast },
					{ stage: 'classify (spatial index)', ms: report.stages.classifyIndexed },
					{ stage: 'classify (2.5D SAH-BVH)', ms: report.stages.classifyBvh },
					{ stage: 'Slice drag step (ms)', ms: report.stages.dragStep },
					{ stage: 'return-to-start after drag (µs/eval, 50)', ms: report.stages.memoHit },
				],
				['stage', 'ms'],
			),
		);
	}

	const summary = reports.map((report) => ({
		fixture: report.name,
		walls: report.sizes.walls,
		sources: report.sizes.sectionSources,
		faces: report.sizes.sectionFaces,
		fragments: report.sizes.sectionFragments,
		compile: report.stages.compile,
		plan: report.stages.plan,
		section: report.stages.section,
		visibility: report.stages.sectionVisibility,
		mesh: report.stages.meshSection,
		paper: report.stages.sectionPaper,
		scene: report.stages.sectionSheetScene,
		pick: report.stages.pickPerPointer,
		drag: report.stages.dragStep,
	}));
	console.log('\n## Summary');
	console.log(
		table(summary, [
			'fixture',
			'walls',
			'sources',
			'faces',
			'fragments',
			'compile',
			'plan',
			'section',
			'visibility',
			'mesh',
			'paper',
			'scene',
			'pick',
			'drag',
		]),
	);

	const directory = process.env.SL_REPORT_DIR ?? join(tmpdir(), 'biskiq-sl-family');
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, 'report.json'), JSON.stringify({ generatedAt: new Date().toISOString(), reports }, null, 2));
	console.log(`\nreport: ${join(directory, 'report.json')}`);
}

// `SL_PROBE_LIB=1` lets the audit harness import the fixture builder without
// running a full measurement run.
if (process.env.SL_PROBE_LIB !== '1') main();
