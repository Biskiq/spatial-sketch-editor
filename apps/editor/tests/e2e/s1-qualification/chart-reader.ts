/**
 * S1 · diagnostic chart reader and overlay (dev/test only).
 *
 * Reads the unmodified LF1 Study recipe, applies the Study's own edits through
 * the accepted planners (move the Window by +0.5 m; lengthen and stretch the
 * Stele) and reports the S1 remap trace: matched area, false matches, births,
 * work and initial/final error. The overlay draws the Window Wall's chart
 * domains and every sample's fate in chart space. Nothing here is shipped or
 * persisted; L0 owns the Laboratory runner that will consume this trace.
 */
import {
	chartBarycentric,
	chartDomainPoint,
	formSurfacePoint,
	formSurfaceTransition,
	locateFormPoint,
	locateChartTriangle,
	type Chart2,
	type ChartDomain,
	type FormChartFrame,
} from '@portfolio/geometry-core';
import { planMoveWallFirstOpening } from '@portfolio/layout-core/wall';
import type { LayoutDocumentFields } from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { surfaceKey } from '@portfolio/layout-core/plan';
import type { SceneFormEntity, SceneFormSource } from '@portfolio/project-model/scene';
import { evaluateFormMesh, formEvaluationKey } from '$lib/content/form-evaluation';
import {
	layoutSurfaceTransition,
	layoutWallChart,
} from '$lib/render/correspondence/layout-correspondence';
import { layoutWallAnswer } from '$lib/render/correspondence/layout-surface-answers';
import { formSurfaceAnswer } from '$lib/render/correspondence/trace-participants';
import { buildFormGeometry } from '$lib/render/entities/form-geometry';
import { buildStudyProject, STUDY_IDS, STUDY_WINDOW } from '../lf1-study/study-recipe';
import {
	rayWitness,
	reconstructMesh,
	wallWitness,
	type ClaimedPoint,
	type MeshReconstruction,
	type RayWitness,
} from './chart-evidence';

export const S1_READER_VERSION = 's1-chart-reader@2';
export const S1_WINDOW_MOVE = 0.5;
const STEP = 0.02;

type Fate = 'mapped' | 'born' | 'refused' | 'false-match';
export type ChartSample = { readonly role: string; readonly point: Chart2; readonly fate: Fate };

export type RemapTrace = {
	readonly reader: string;
	readonly case: string;
	readonly samples: number;
	readonly matchedArea: number;
	readonly bornArea: number;
	readonly falseMatches: number;
	readonly births: number;
	readonly refusedOld: number;
	/** Refused old samples that fall in the moved Window's authored hole core. */
	readonly refusedInHoleCore: number;
	readonly work: { readonly chartTriangles: number; readonly milliseconds: number };
	/** Worst world distance between a mapped sample and its predecessor point. */
	readonly initialError: number;
	/** Worst chart round-trip error new → old → new. */
	readonly finalError: number;
	/** Mapped samples whose inverse refused: counted, never folded into `finalError`. */
	readonly missingInverse: number;
	/** Every rendered vertex of both revisions rebuilt from its owner's chart. */
	readonly meshReconstruction: { readonly before: MeshReconstruction; readonly after: MeshReconstruction };
	/** Mapped samples checked by a real ray against the previous rendered mesh. */
	readonly rayWitness: RayWitness;
	readonly pieces: readonly {
		role: string;
		source: string | null;
		class: string;
		overlapArea: number;
		newArea: number;
		worstMetricError: number;
		mapEligible: boolean;
		inverseEligible: boolean;
		worstDisplacement: number;
		physicallyUnchanged: boolean;
	}[];
	/** Roles whose physical coverage or placement changed (not merely those that lost a map). */
	readonly touchedRoleKeys: readonly string[];
};

function positionAt(domain: ChartDomain, point: Chart2) {
	const triangle = locateChartTriangle(domain.chart, point);
	if (triangle < 0) return null;
	const [a, b, c] = domain.chart[triangle]!;
	return chartDomainPoint(domain, triangle, chartBarycentric(point, a, b, c)!)?.position ?? null;
}

const MAX_RAY_CLAIMS = 4000;

/** Position and frame at a chart point, located away from triangle edges (rays stay unambiguous). */
function frameAt(domain: ChartDomain, point: Chart2) {
	const triangle = locateChartTriangle(domain.chart, point);
	if (triangle < 0) return null;
	const [a, b, c] = domain.chart[triangle]!;
	const weights = chartBarycentric(point, a, b, c)!;
	if (Math.min(...weights) < 1e-3) return null;
	const evaluated = chartDomainPoint(domain, triangle, weights);
	return evaluated && { position: evaluated.position, normal: evaluated.normal, dPda: evaluated.dPda, dPdb: evaluated.dPdb };
}

function grid(domain: ChartDomain): Chart2[] {
	const corners = domain.chart.flatMap((triangle) => [...triangle]);
	const us = corners.map((p) => p[0]);
	const vs = corners.map((p) => p[1]);
	const points: Chart2[] = [...corners];
	for (let u = Math.min(...us); u <= Math.max(...us); u += STEP)
		for (let v = Math.min(...vs); v <= Math.max(...vs); v += STEP) points.push([u, v]);
	return points.filter((point) => locateChartTriangle(domain.chart, point) >= 0);
}

/**
 * The authored hole core of the moved Window in chart space: its width along
 * chainage and its height up to the springline (the rounded head can rise at
 * most half the width). Independent of the mesh: a sample here has no wall.
 */
function insideWindowCore(point: Chart2, offset: number): boolean {
	const margin = 1e-6;
	return (
		point[0] > offset + margin &&
		point[0] < offset + STUDY_WINDOW.width - margin &&
		point[1] > STUDY_WINDOW.sillHeight + margin &&
		point[1] < STUDY_WINDOW.sillHeight + STUDY_WINDOW.height - STUDY_WINDOW.width / 2 - margin
	);
}

export type WindowReading = {
	readonly trace: RemapTrace;
	readonly overlay: string;
	readonly before: readonly ChartDomain[];
	readonly after: readonly ChartDomain[];
	readonly samples: readonly ChartSample[];
};

export async function readStudyWindowMove(artworkAssetId: string): Promise<WindowReading> {
	const { project } = await buildStudyProject({ projectId: 'project-s1-reader', artworkAssetId });
	const layout = project.units.layout.data as LayoutDocumentFields;
	const opening = layout.openings.find((candidate) => candidate.id === STUDY_IDS.window)!;
	const moved = planMoveWallFirstOpening(layout, opening.id, opening.offset + S1_WINDOW_MOVE);
	if (moved.kind !== 'success') throw new Error(JSON.stringify(moved.rejection));
	const started = performance.now();
	const chartOf = (document: LayoutDocumentFields) => {
		const chart = layoutWallChart(compileWallFirstLayoutGeometry(document).geometry, opening.wallId);
		if ('kind' in chart) throw new Error(`${chart.code}: ${chart.message}`);
		return chart;
	};
	const beforeChart = chartOf(layout);
	const afterChart = chartOf(moved.document);
	const before = beforeChart.domains;
	const after = afterChart.domains;
	const transition = layoutSurfaceTransition(before, after);
	const claims: ClaimedPoint[] = [];
	let missingInverse = 0;
	const samples: ChartSample[] = [];
	let initialError = 0;
	let finalError = 0;
	let falseMatches = 0;
	const newOffset = opening.offset + S1_WINDOW_MOVE;
	for (const domain of after) {
		const previous = before.find((candidate) => candidate.roleKey === domain.roleKey)!;
		for (const point of grid(domain)) {
			const old = transition.toOld(domain.roleKey, point);
			if (old === null) {
				samples.push({ role: domain.roleKey, point, fate: 'born' });
				continue;
			}
			const landsOnOtherRole = old.roleKey !== domain.roleKey;
			const now = positionAt(domain, point)!;
			const was = positionAt(previous, old.point)!;
			const moved = Math.hypot(now[0] - was[0], now[1] - was[1], now[2] - was[2]);
			initialError = Math.max(initialError, moved);
			const back = transition.toNew(old.roleKey, old.point);
			if (back === null) missingInverse += 1;
			else finalError = Math.max(finalError, Math.hypot(back.point[0] - point[0], back.point[1] - point[1]));
			const frame = frameAt(domain, point);
			if (frame !== null && claims.length < MAX_RAY_CLAIMS && (samples.length % 5 === 0))
				claims.push({ oldRole: old.roleKey, oldPoint: old.point, ...frame });
			// Illegal: onto the other side, into the authored hole, or onto a different spot.
			const fate: Fate =
				landsOnOtherRole || insideWindowCore(point, newOffset) || moved > 1e-6 ? 'false-match' : 'mapped';
			if (fate === 'false-match') falseMatches += 1;
			samples.push({ role: domain.roleKey, point, fate });
		}
		// Old points with no successor must lie in the moved Window and must not transfer.
		for (const point of grid(previous)) {
			if (locateChartTriangle(domain.chart, point) >= 0) continue;
			const target = transition.toNew(domain.roleKey, point);
			const fate: Fate = target === null ? 'refused' : 'false-match';
			if (fate === 'false-match') falseMatches += 1;
			samples.push({ role: domain.roleKey, point, fate });
		}
	}
	const milliseconds = performance.now() - started;
	const pieces = transition.pieces.map((piece) => ({
		role: piece.roleKey,
		source: piece.sourceRoleKey,
		class: piece.class,
		overlapArea: piece.overlapArea,
		newArea: piece.newArea,
		worstMetricError: piece.worstMetricError,
		mapEligible: piece.mapEligible,
		inverseEligible: piece.inverseEligible,
		worstDisplacement: piece.worstDisplacement,
		physicallyUnchanged: piece.physicallyUnchanged,
	}));
	const reconstruction = (chart: typeof beforeChart) =>
		reconstructMesh(
			chart.mesh.indices.length / 3,
			(triangle, corner) => {
				const vertex = chart.mesh.indices[triangle * 3 + corner]!;
				return [chart.mesh.positions[vertex * 3]!, chart.mesh.positions[vertex * 3 + 1]!, chart.mesh.positions[vertex * 3 + 2]!];
			},
			(triangle, weights) => layoutWallAnswer(chart, triangle, weights),
		);
	const holeCore = samples.filter(
		(sample) => sample.fate === 'refused' && insideWindowCore(sample.point, newOffset),
	).length;
	const trace: RemapTrace = {
		reader: S1_READER_VERSION,
		case: `study-window-move:+${S1_WINDOW_MOVE}m`,
		samples: samples.length,
		matchedArea: pieces.reduce((total, piece) => total + piece.overlapArea, 0),
		bornArea: pieces.reduce((total, piece) => total + Math.max(0, piece.newArea - piece.overlapArea), 0),
		falseMatches,
		births: samples.filter((sample) => sample.fate === 'born').length,
		refusedOld: samples.filter((sample) => sample.fate === 'refused').length,
		refusedInHoleCore: holeCore,
		work: { chartTriangles: [...before, ...after].reduce((n, d) => n + d.chart.length, 0), milliseconds },
		initialError,
		finalError,
		missingInverse,
		meshReconstruction: { before: reconstruction(beforeChart), after: reconstruction(afterChart) },
		rayWitness: rayWitness(wallWitness(beforeChart), claims),
		pieces,
		touchedRoleKeys: transition.touchedRoleKeys,
	};
	return { trace, before, after, samples, overlay: overlaySvg(before, after, samples, opening.wallId) };
}

const COLOURS: Record<Fate, string> = {
	mapped: '#3a8f5c',
	born: '#e08a1e',
	refused: '#c0392b',
	'false-match': '#ff00ff',
};

/** Chart-space overlay: one panel per Wall side, old (grey) and new (blue) domains, sample fates. */
export function overlaySvg(
	before: readonly ChartDomain[],
	after: readonly ChartDomain[],
	samples: readonly ChartSample[],
	wallId: string,
): string {
	const scale = 90;
	const pad = 30;
	const panels = after.map((domain) => domain.roleKey).sort();
	const all = [...before, ...after].flatMap((d) => d.chart.flatMap((t) => [...t]));
	const minU = Math.min(...all.map((p) => p[0]));
	const maxU = Math.max(...all.map((p) => p[0]));
	const minV = Math.min(...all.map((p) => p[1]));
	const maxV = Math.max(...all.map((p) => p[1]));
	const width = (maxU - minU) * scale + pad * 2;
	const panelHeight = (maxV - minV) * scale + pad * 2;
	const x = (u: number) => pad + (u - minU) * scale;
	const y = (v: number, panel: number) => panel * panelHeight + pad + (maxV - v) * scale;
	const poly = (triangle: readonly Chart2[], panel: number) =>
		triangle.map((p) => `${x(p[0]).toFixed(2)},${y(p[1], panel).toFixed(2)}`).join(' ');
	const parts: string[] = [];
	panels.forEach((role, panel) => {
		const label = role === surfaceKey({ kind: 'wall-side', wallId, side: 'left' }) ? 'left' : 'right';
		parts.push(`<text x="${pad}" y="${panel * panelHeight + 18}" font-size="13" font-family="monospace">wall-side ${label} · chart (chainage m, height m)</text>`);
		for (const triangle of before.find((d) => d.roleKey === role)?.chart ?? [])
			parts.push(`<polygon points="${poly(triangle, panel)}" fill="none" stroke="#999" stroke-width="0.6"/>`);
		for (const triangle of after.find((d) => d.roleKey === role)?.chart ?? [])
			parts.push(`<polygon points="${poly(triangle, panel)}" fill="#2d6cdf14" stroke="#2d6cdf" stroke-width="0.8"/>`);
		// Display thinning only: one dot per 6 cm cell and fate keeps the file reviewable.
		const shown = new Set<string>();
		for (const sample of samples.filter((s) => s.role === role && s.fate !== 'mapped')) {
			const cell = `${sample.fate}:${Math.floor(sample.point[0] / 0.06)}:${Math.floor(sample.point[1] / 0.06)}`;
			if (shown.has(cell)) continue;
			shown.add(cell);
			parts.push(`<circle cx="${x(sample.point[0]).toFixed(2)}" cy="${y(sample.point[1], panel).toFixed(2)}" r="1.6" fill="${COLOURS[sample.fate]}"/>`);
		}
	});
	const legend = (Object.keys(COLOURS) as Fate[])
		.map((fate, index) => `<circle cx="${pad + index * 120}" cy="${panels.length * panelHeight + 10}" r="4" fill="${COLOURS[fate]}"/><text x="${pad + index * 120 + 8}" y="${panels.length * panelHeight + 14}" font-size="12" font-family="monospace">${fate}</text>`)
		.join('');
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width.toFixed(0)}" height="${(panels.length * panelHeight + 30).toFixed(0)}" viewBox="0 0 ${width.toFixed(0)} ${(panels.length * panelHeight + 30).toFixed(0)}"><rect width="100%" height="100%" fill="#fff"/>${parts.join('')}${legend}</svg>\n`;
}

/** The Stele: lengthen the extrusion and stretch it, through the kernel's own provenance. */
export async function readStudySteleEdit(artworkAssetId: string) {
	const { project } = await buildStudyProject({ projectId: 'project-s1-reader', artworkAssetId });
	const stele = project.units.scene.data.entities.find(
		(entity): entity is SceneFormEntity => entity.kind === 'form' && entity.id === STUDY_IDS.sculpture,
	)!;
	const evaluation = (form: SceneFormSource) => {
		const mesh = evaluateFormMesh(form);
		if (mesh === null || form.generator.kind !== 'extrude') throw new Error('Stele did not evaluate');
		const frame: FormChartFrame = {
			plane: form.generator.plane,
			extent: form.generator.extent,
			scale: form.scale,
		};
		return { mesh, frame, contentId: formEvaluationKey(form) };
	};
	const before = evaluation(stele.form);
	const generator = stele.form.generator as Extract<SceneFormSource['generator'], { kind: 'extrude' }>;
	const after = evaluation({
		...stele.form,
		generator: { ...generator, extent: generator.extent * 1.5 },
		scale: [1.2, 1, 1],
	});
	const transition = formSurfaceTransition(before, after);
	let worst = 0;
	let mapped = 0;
	let births = 0;
	let missingInverse = 0;
	/** The authored edit as a local map: x scales by 1.2, the extrusion axis by 1.5 on the far cap. */
	const residual = { worst: 0 };
	const metric = new Map<string, { a: [number, number]; b: [number, number] }>();
	const probes = [
		[1 / 3, 1 / 3, 1 / 3],
		[0.8, 0.1, 0.1],
		[0.1, 0.8, 0.1],
		[0.1, 0.1, 0.8],
	] as const;
	const length = (v: readonly number[]) => Math.hypot(v[0]!, v[1]!, v[2]!);
	const axis = before.frame.plane === 'plan' ? 1 : 2;
	for (let index = 0; index < (after.mesh.indices.length / 3) * probes.length; index += 1) {
		const triangle = Math.floor(index / probes.length);
		const point = formSurfacePoint(after.mesh, after.frame, triangle, probes[index % probes.length]!);
		if ('kind' in point) throw new Error(point.message);
		const old = transition.toOld(point.roleKey, point.intrinsic);
		if (old === null) {
			births += 1;
			continue;
		}
		mapped += 1;
		const back = transition.toNew(point.roleKey, old);
		if (back === null) missingInverse += 1;
		else worst = Math.max(worst, Math.hypot(back[0] - point.intrinsic[0], back[1] - point.intrinsic[1]));
		// Independent: locate the claimed old point on the previous evaluated mesh.
		const located = locateFormPoint(before.mesh, before.frame, point.roleKey, old);
		if (located === null) throw new Error(`no previous point for ${point.roleKey}`);
		const was = formSurfacePoint(before.mesh, before.frame, located.triangle, located.barycentric);
		if ('kind' in was) throw new Error(was.message);
		const expected = [...was.position];
		expected[0] = expected[0]! * 1.2;
		if (point.roleKey === 'cap:top') expected[axis] = expected[axis]! * 1.5;
		residual.worst = Math.max(
			residual.worst,
			Math.hypot(...point.position.map((value, k) => value - expected[k]!)),
		);
		const entry = metric.get(point.roleKey) ?? { a: [Infinity, -Infinity], b: [Infinity, -Infinity] };
		const ra = length(point.dPda) / length(was.dPda);
		const rb = length(point.dPdb) / length(was.dPdb);
		entry.a = [Math.min(entry.a[0], ra), Math.max(entry.a[1], ra)];
		entry.b = [Math.min(entry.b[0], rb), Math.max(entry.b[1], rb)];
		metric.set(point.roleKey, entry);
	}
	const rendered = buildFormGeometry(after.mesh, after.frame.plane).getAttribute('position');
	const answer = formSurfaceAnswer(after.mesh, after.frame);
	return {
		reader: S1_READER_VERSION,
		case: 'study-stele:extent×1.5,scale-x×1.2',
		mapped,
		births,
		finalError: worst,
		missingInverse,
		/** Worst distance between a mapped point and the authored edit applied to its witnessed predecessor. */
		authoredMapResidual: residual.worst,
		/** Per role: [min, max] of |∂P/∂a| and |∂P/∂b| new/old over mapped samples. */
		metricRatios: Object.fromEntries([...metric].sort(([a], [b]) => a.localeCompare(b))),
		meshReconstruction: reconstructMesh(
			after.mesh.indices.length / 3,
			(triangle, corner) => {
				const vertex = after.mesh.indices[triangle * 3 + corner]!;
				return [rendered.getX(vertex), rendered.getY(vertex), rendered.getZ(vertex)];
			},
			(triangle, weights) => answer(triangle, weights, 0),
		),
		classes: Object.fromEntries(transition.pieces.map((piece) => [piece.roleKey, piece.class])),
		touchedRoleKeys: transition.touchedRoleKeys,
	};
}
