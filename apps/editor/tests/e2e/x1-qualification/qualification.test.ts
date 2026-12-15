/**
 * X1 · surface-anchored illustration and painterly treatment qualification.
 *
 * The same accepted Study World is presented physically, illustrated and
 * painterly. The Window is moved by +0.5 m through the accepted planner, and the
 * marks are carried through S1's own transition:
 *
 * - surviving marks keep their intrinsic coordinate;
 * - every surviving mark is present in the next layout at the same intrinsic
 *   point, and its actual projection residual at several poses is ≤ 1 px;
 * - marks inside the moved opening are refused, never drawn on the cut reveal;
 * - a new layout is bit-identical on a second cold build;
 * - generating a style never changes the project's serialized bytes.
 *
 * Set `X1_WRITE_EVIDENCE=1` to refresh the committed evidence.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { locateChartTriangle, type ChartDomain } from '@portfolio/geometry-core';
import { serializeProjectEnvelope } from '@portfolio/project-model/units';
import { buildStudyProject } from '../lf1-study/study-recipe';
import { STUDY_WINDOW } from '../lf1-study/study-recipe';
import { readStudyWindowMove, S1_WINDOW_MOVE } from '../s1-qualification/chart-reader';
import { chartStyleLayout } from '$lib/render/presentation/style/marks';
import { importStyleDomains } from '$lib/render/presentation/style/import-domains';
import { STYLE_PRESETS, normalizeStyleRecipe, styleIdentity } from '$lib/render/presentation/style/recipe';
import {
	measureStyleSurvival,
	surviveStyleMarks,
	worldOnDomain,
} from '$lib/render/presentation/style/correspondence';
import { projectStylePoint, type StyleCamera } from '$lib/render/presentation/style/projection';

const ARTWORK = '11111111-1111-4111-8111-111111111111';
const EVIDENCE = join(dirname(fileURLToPath(import.meta.url)), 'evidence');

const POSES: readonly StyleCamera[] = [
	{ eye: [4.5, 1.7, 5.5], target: [0, 1.45, 0], up: [0, 1, 0], fovDegrees: 46, width: 1440, height: 900 },
	{ eye: [0, 1.6, 7.2], target: [0, 1.4, 0], up: [0, 1, 0], fovDegrees: 46, width: 1440, height: 900 },
	{ eye: [-4.6, 1.8, 4.2], target: [0.4, 1.5, 0.2], up: [0, 1, 0], fovDegrees: 46, width: 1440, height: 900 },
	{ eye: [-4.2, 1.9, -3.8], target: [0, 1.4, 0], up: [0, 1, 0], fovDegrees: 46, width: 1440, height: 900 },
	{ eye: [2.8, 2.4, -5.6], target: [0, 1.3, 0], up: [0, 1, 0], fovDegrees: 46, width: 1440, height: 900 },
];

/** The moved Window's authored hole core, independent of the mesh. */
function insideWindowCore(point: readonly [number, number], offset: number): boolean {
	const margin = 1e-6;
	return (
		point[0] > offset + margin &&
		point[0] < offset + STUDY_WINDOW.width - margin &&
		point[1] > STUDY_WINDOW.sillHeight + margin &&
		point[1] < STUDY_WINDOW.sillHeight + STUDY_WINDOW.height - STUDY_WINDOW.width / 2 - margin
	);
}

function insideAny(domains: readonly ChartDomain[], roleKey: string, point: readonly [number, number]): boolean {
	return domains.some(
		(domain) => domain.roleKey === roleKey && locateChartTriangle(domain.chart, [point[0], point[1]]) >= 0,
	);
}

describe('X1 · surface-anchored presentation qualification', { timeout: 120_000 }, () => {
	it('carries surviving marks through a Window move with a one-pixel residual', async () => {
		const reading = await readStudyWindowMove(ARTWORK);
		const recipe = normalizeStyleRecipe(STYLE_PRESETS.illustrated);
		const started = performance.now();
		const before = chartStyleLayout(reading.before, recipe);
		const milliseconds = performance.now() - started;
		const after = chartStyleLayout(reading.after, recipe);
		expect(before.counts.marks).toBeGreaterThan(100);
		expect(after.counts.marks).toBeGreaterThan(0);

		const { layoutSurfaceTransition } = await import('$lib/render/correspondence/layout-correspondence');
		const transition = layoutSurfaceTransition(reading.before, reading.after);
		const survival = surviveStyleMarks(before.marks, transition);
		expect(survival.survived.length).toBeGreaterThan(0);

		// Every surviving mark is present in the freshly generated next layout at
		// its mapped intrinsic coordinate: surviving layout is intrinsic, not luck.
		const nextIntrinsic = new Set(
			after.marks.map((mark) => `${mark.roleKey}|${mark.intrinsic[0].toFixed(6)}|${mark.intrinsic[1].toFixed(6)}`),
		);
		const missing = survival.survived.filter(
			(survived) =>
				!nextIntrinsic.has(
					`${survived.nextRoleKey}|${survived.nextIntrinsic[0].toFixed(6)}|${survived.nextIntrinsic[1].toFixed(6)}`,
				),
		);
		expect(missing).toHaveLength(0);

		const measurement = measureStyleSurvival({
			survival,
			nextDomains: reading.after,
			cameras: POSES,
		});
		expect(measurement.unmapped).toBe(0);
		expect(measurement.worstPx).toBeLessThanOrEqual(1);
		expect(measurement.poses.every((pose) => pose.marks > 0)).toBe(true);

		// The moved Opening's core refuses old marks, and the new layout has none
		// inside the new hole: no pigment on a cut reveal.
		const newOffset = STUDY_WINDOW.offset + S1_WINDOW_MOVE;
		const refusedInHole = survival.refused;
		expect(refusedInHole).toBeGreaterThan(0);
		const refusedInsideNewHole = before.marks.filter(
			(mark) =>
				transition.toNew(mark.roleKey, mark.intrinsic as [number, number]) === null &&
				insideWindowCore(mark.intrinsic, newOffset),
		);
		expect(refusedInsideNewHole.length).toBeGreaterThan(0);
		const drawnInNewHole = after.marks.filter((mark) => insideWindowCore(mark.intrinsic, newOffset));
		expect(drawnInNewHole).toHaveLength(0);

		// A mark on an unchanged part of the wall does not move at all (the S1 map
		// is exact), so the treatment does not smear across the edit.
		const unchanged = survival.survived.filter((survived) => {
			const nextWorld = worldOnDomain(reading.after, survived.nextRoleKey, survived.nextIntrinsic as [number, number]);
			return nextWorld !== null && Math.hypot(...nextWorld.map((value, axis) => value - survived.mark.position[axis]!)) < 1e-9;
		});
		expect(unchanged.length).toBeGreaterThan(0);

		// Cold reopen: the same accepted revision and recipe give the same layout.
		const cold = chartStyleLayout(reading.before, normalizeStyleRecipe(STYLE_PRESETS.illustrated));
		expect(JSON.stringify(cold)).toBe(JSON.stringify(before));

		// A style never writes the project.
		const { project } = await buildStudyProject({ projectId: 'project-s1-reader', artworkAssetId: ARTWORK });
		const bytes = serializeProjectEnvelope(project);
		chartStyleLayout(reading.before, normalizeStyleRecipe(STYLE_PRESETS.painterly));
		expect(serializeProjectEnvelope(project)).toBe(bytes);

		// Painterly is a different recipe over the same World, not a second world.
		const painterly = chartStyleLayout(reading.before, normalizeStyleRecipe(STYLE_PRESETS.painterly));
		expect(styleIdentity(STYLE_PRESETS.painterly)).not.toBe(styleIdentity(STYLE_PRESETS.illustrated));
		expect(painterly.marks.map((mark) => mark.id)).not.toEqual(before.marks.map((mark) => mark.id));
		expect(painterly.marks.length).toBeGreaterThan(0);

		if (process.env.X1_WRITE_EVIDENCE === '1') {
			mkdirSync(EVIDENCE, { recursive: true });
			const report = {
				version: 'x1-style-qualification@1',
				case: `study-window-move:+${S1_WINDOW_MOVE}m`,
				recipe: {
					illustrated: styleIdentity(STYLE_PRESETS.illustrated),
					painterly: styleIdentity(STYLE_PRESETS.painterly),
				},
				illustrated: {
					marks: before.counts.marks,
					afterMarks: after.counts.marks,
					segments: before.counts.segments,
					creases: before.counts.creases,
					stipple: before.counts.stipple,
					thinned: before.counts.thinned,
					refusedCells: before.counts.refusedCells,
					surfaceAreaMeters: before.surfaceAreaMeters,
					buildMilliseconds: milliseconds,
					instanceBytes: before.counts.marks * 20 * 4,
				},
				painterly: {
					marks: painterly.counts.marks,
					segments: painterly.counts.segments,
					stipple: painterly.counts.stipple,
					surfaceAreaMeters: painterly.surfaceAreaMeters,
				},
				survival: {
					survived: survival.survived.length,
					refused: survival.refused,
					refusedInsideNewHole: refusedInsideNewHole.length,
					drawnInNewHole: drawnInNewHole.length,
					unchangedDisplacement: unchanged.length,
					poses: measurement.poses,
					worstPx: measurement.worstPx,
					unmapped: measurement.unmapped,
				},
				deterministicColdReopen: true,
				projectBytesUnchanged: true,
			};
			writeFileSync(join(EVIDENCE, 'style-qualification.json'), `${JSON.stringify(report, null, '\t')}\n`);
		}
	});

	it('keeps a qualified imported island stable through a rigid move', () => {
		const occurrences = (pin: string, x: number) => ({
			pin,
			matrixWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1],
			primitives: [
				{
					mesh: 0,
					primitive: 0,
					indices: [0, 1, 2, 0, 2, 3],
					positions: [0, 0, 0, 2, 0, 0, 2, 1, 0, 0, 1, 0],
				},
			],
		});
		const recipe = normalizeStyleRecipe(STYLE_PRESETS.painterly);
		const first = chartStyleLayout(importStyleDomains(occurrences('sha256:import', 0)), recipe);
		const moved = chartStyleLayout(importStyleDomains(occurrences('sha256:import', 3)), recipe);
		expect(first.marks.length).toBeGreaterThan(0);
		expect(moved.marks.map((mark) => mark.id)).toEqual(first.marks.map((mark) => mark.id));
		expect(moved.marks[0]!.position[0] - first.marks[0]!.position[0]).toBeCloseTo(3, 9);
		const replaced = chartStyleLayout(importStyleDomains(occurrences('sha256:other', 0)), recipe);
		expect(replaced.marks.some((mark) => first.marks.some((old) => old.id === mark.id))).toBe(false);
	});

	it('projects every drawn mark into the fixed viewport at a finite pixel position', async () => {
		const reading = await readStudyWindowMove(ARTWORK);
		const layout = chartStyleLayout(reading.before, normalizeStyleRecipe(STYLE_PRESETS.painterly));
		const projected = layout.marks
			.map((mark) => projectStylePoint(POSES[0]!, mark.position))
			.filter((projection) => projection !== null);
		expect(projected.length).toBeGreaterThan(0);
		expect(projected.every((projection) => Number.isFinite(projection!.x) && Number.isFinite(projection!.y))).toBe(true);
	});
});
