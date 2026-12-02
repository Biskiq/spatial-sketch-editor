import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { facePoseFromBounds } from '@portfolio/camera-core/viewport';
import {
	ALIGN_CARD_COVER_PX,
	ALIGN_INDEX_LANE_PX,
	chartOfBasis,
	chartToWorld,
	dragAlignment,
	faceBoundsOf,
	faceScreenAxes,
	handleLattice,
	handleMetersOf,
	planFitBoundsOf,
	planScreenAxes,
	placingAlignment,
	regionFraming,
	samplingOf,
	samplingOfAlignment,
	scaleAlignmentAbout,
	screenToUvDelta,
	snapOffset,
	tileGridLines,
	tileToUv,
	turnAlignmentAbout,
	turnAlignmentBy,
	uvToTile,
	type AlignSampling
} from '$lib/authoring/look/align-chart';
import { composeMetricAlignment, type MetricAlignment } from '@portfolio/project-model/materials';
import type { MetricSurfaceBasis } from '@portfolio/layout-core/plan';

/** The sampling graph's own arithmetic (`finish-sampling.ts` `sampleUv`), transcribed. */
function referenceSample(uv: readonly [number, number], s: AlignSampling): [number, number] {
	const cos = Math.cos(s.rotation);
	const sin = Math.sin(s.rotation);
	const cx = uv[0] - 0.5;
	const cy = uv[1] - 0.5;
	const rx = cx * cos + cy * sin;
	const ry = cx * -sin + cy * cos;
	return [rx * s.repeat[0] + 0.5 + s.offset[0], ry * s.repeat[1] + 0.5 + s.offset[1]];
}

const metric = (tile: [number, number], rotation = 0, offset: [number, number] = [0, 0]) =>
	samplingOf({ kind: 'target', metric: { tileMeters: tile, rotation, offset } }, [1, 1]);

const alignment = (
	scale = 1,
	angle = 0,
	offsetMeters: [number, number] = [0.5, 0.5]
): MetricAlignment => ({ scale, angle, offsetMeters });

/** A horizontal Layout basis: u = x, v = −z, from the face bounds. */
const floorBasis = (
	floorY = 0,
	minX = 0,
	maxX = 4,
	minZ = 0,
	maxZ = 3
): MetricSurfaceBasis => ({
	kind: 'basis',
	surface: { kind: 'room-floor', roomId: 'r' },
	chart: 'horizontal',
	origin: [0, floorY, 0],
	uAxis: [1, 0, 0],
	vAxis: [0, 0, -1],
	uvMeters: [1, 1],
	uMeters: [minX, maxX],
	vMeters: [-maxZ, -minZ],
	baseY: floorY,
	run: null
});

const floorChart = (floorY = 0, minX = 0, maxX = 4, minZ = 0, maxZ = 3) =>
	chartOfBasis(floorBasis(floorY, minX, maxX, minZ, maxZ));

describe('Align chart: assignment-local composition', () => {
	it('matches the renderer sampling and inverts exactly', () => {
		const base = metric([0.6, 0.4], 0.7, [0.25, 0.8]);
		const local = alignment(1.7, 0.35, [1.2, -0.4]);
		const s = samplingOfAlignment(base, local);
		const composed = composeMetricAlignment(
			{ repeat: base.repeat, rotation: base.rotation, offset: base.offset },
			local
		);
		expect(s.repeat[0]).toBeCloseTo(composed.repeat[0], 12);
		expect(s.repeat[1]).toBeCloseTo(composed.repeat[1], 12);
		expect(s.rotation).toBeCloseTo(composed.rotation, 12);
		expect(s.offset[0]).toBeCloseTo(composed.offset[0], 12);
		expect(s.offset[1]).toBeCloseTo(composed.offset[1], 12);
		expect(s.tileMeters[0]).toBeCloseTo(base.tileMeters[0] / 1.7, 12);
		const wrap = (v: number) => v - Math.round(v);
		for (const uv of [[0, 0], [3.2, 1.1], [-0.4, 2.5], [0.5, 0.5]] as const) {
			const t = uvToTile(uv, s);
			const ref = referenceSample(uv, s);
			// The renderer floors tiles, so an integer shift is the same phase.
			expect(wrap(t[0] - ref[0])).toBeCloseTo(0, 10);
			expect(wrap(t[1] - ref[1])).toBeCloseTo(0, 10);
			const back = tileToUv(t, s);
			expect(back[0]).toBeCloseTo(uv[0], 10);
			expect(back[1]).toBeCloseTo(uv[1], 10);
		}
	});

	it('is the identity when no local field is authored', () => {
		const base = metric([0.6, 0.4], 0.7, [0.25, 0.8]);
		expect(samplingOfAlignment(base, null)).toBe(base);
	});

	it('reads a uv mapping as tile fractions of native uv', () => {
		const s = samplingOf({ kind: 'uv', set: 0, repeat: [4, 2], rotation: 0, offset: [0.1, 0] }, [1, 1]);
		expect(s.tileMeters).toEqual([0.25, 0.5]);
		expect(s.offset).toEqual([0.1, 0]);
	});

	it('draws tile boundaries where t_x or t_y is an integer, clipped to the surface', () => {
		const chart = floorChart(0, 0, 2, 0, 1);
		const lines = tileGridLines(chart, metric([0.5, 0.5]))!;
		// t = 2·(uv − ½) + ½ → integers at uv ≡ 0.25 (mod 0.5)
		const xs = lines.filter((l) => l.axis === 'x').map((l) => l.from[0]).sort((a, b) => a - b);
		const ys = lines.filter((l) => l.axis === 'y').map((l) => l.from[1]).sort((a, b) => a - b);
		expect(xs.map((v) => Number(v.toFixed(6)))).toEqual([0.25, 0.75, 1.25, 1.75]);
		expect(ys.map((v) => Number(v.toFixed(6)))).toEqual([-0.75, -0.25]);
		for (const line of lines) {
			for (const p of [line.from, line.to]) {
				const t = uvToTile(p, metric([0.5, 0.5]));
				expect(Math.abs(t[line.axis === 'x' ? 0 : 1] - line.k)).toBeLessThan(1e-9);
			}
		}
	});

	it('refuses an illegible grid instead of drawing thousands of lines', () => {
		const chart = floorChart(0, 0, 50, 0, 50);
		expect(tileGridLines(chart, metric([0.02, 0.02]))).toBeNull();
	});

	it('places the square handle on a tile corner inside the surface', () => {
		const chart = floorChart(0, 1, 4, 0, 3);
		const s = metric([0.8, 0.8], 0.4, [0.3, 0.6]);
		const { k, uv } = handleLattice(chart, s, [chart.uMin, chart.vMin]);
		const t = uvToTile(uv, s);
		expect(t[0]).toBeCloseTo(k[0], 9);
		expect(t[1]).toBeCloseTo(k[1], 9);
		expect(uv[0]).toBeGreaterThanOrEqual(chart.uMin - 1e-9);
		expect(uv[1]).toBeGreaterThanOrEqual(chart.vMin - 1e-9);
	});

	it('drags the held tile corner onto a 1 cm chart grid (1 mm with Shift)', () => {
		const base = metric([0.5, 0.5], Math.PI / 6, [0.1, 0.2]);
		const start = alignment(1, 0, [0.5, 0.5]);
		const k: [number, number] = [2, 3];
		const startUv = tileToUv(k, samplingOfAlignment(base, start));
		const target: [number, number] = [startUv[0] + 0.3, startUv[1] - 0.2];
		const next = dragAlignment({ base, alignment: start, lattice: k, startUv, deltaUv: [0.3, -0.2], fine: false });
		const s = samplingOfAlignment(base, next);
		// The target chart coordinate is snapped first; the corner then lands on
		// it to within the 1 mm offset solve. Whole-tile wrapping can relabel
		// which lattice point carries the corner; the appearance is unchanged,
		// so compare the nearest lattice corner.
		const nearestCorner = (sampling: AlignSampling) => {
			const t = uvToTile(target, sampling);
			return tileToUv([Math.round(t[0]), Math.round(t[1])], sampling);
		};
		const corner = nearestCorner(s);
		const snappedTarget: [number, number] = [Math.round(target[0] * 100) / 100, Math.round(target[1] * 100) / 100];
		expect(Math.abs(corner[0] - snappedTarget[0])).toBeLessThan(1.1e-3);
		expect(Math.abs(corner[1] - snappedTarget[1])).toBeLessThan(1.1e-3);
		expect(Math.abs(next.offsetMeters[0] * 1000 - Math.round(next.offsetMeters[0] * 1000))).toBeLessThan(1e-6);
		const shifted = dragAlignment({ base, alignment: start, lattice: k, startUv, deltaUv: [0.3, -0.2], fine: true });
		const shiftedCorner = nearestCorner(samplingOfAlignment(base, shifted));
		expect(Math.abs(shiftedCorner[0] - target[0])).toBeLessThan(1.1e-3);
		expect(Math.abs(shiftedCorner[1] - target[1])).toBeLessThan(1.1e-3);
		// Offset mode remains available when the control offers the offset itself.
		const offset = dragAlignment({ base, alignment: start, lattice: k, startUv, deltaUv: [0.3, -0.2], fine: false, snap: 'offset' });
		expect(Number.isFinite(offset.offsetMeters[0])).toBe(true);
		expect(snapOffset([0.1234, 0.5], [1, 1], true)).toEqual([0.123, 0.5]);
		expect(snapOffset([0.1234, 0.5], [1, 1], false)).toEqual([0.12, 0.5]);
	});

	it('turns about the square handle: the held corner stays put', () => {
		const base = metric([0.6, 0.6], 0, [0.4, 0.1]);
		const start = alignment(1, 0, [0.5, 0.5]);
		const k: [number, number] = [1, 1];
		const at = tileToUv(k, samplingOfAlignment(base, start));
		const turned = turnAlignmentAbout({
			base,
			alignment: start,
			lattice: k,
			handleUv: at,
			directionUv: [1, 1],
			free: false
		});
		const s = samplingOfAlignment(base, turned);
		expect(s.rotation).toBeCloseTo(Math.PI / 4, 9);
		const t = uvToTile(at, s);
		// A 1 cm offset snap is at most 0.01 / 0.6 tile units here.
		expect(Math.abs(t[0] - Math.round(t[0]))).toBeLessThan(0.01 / 0.6 + 1e-9);
		expect(Math.abs(t[1] - Math.round(t[1]))).toBeLessThan(0.01 / 0.6 + 1e-9);
		const free = turnAlignmentAbout({
			base,
			alignment: start,
			lattice: k,
			handleUv: at,
			directionUv: [Math.cos(0.3), Math.sin(0.3)],
			free: true
		});
		expect(samplingOfAlignment(base, free).rotation).toBeCloseTo(0.3, 6);
	});

	it('turns by keyboard from the effective angle, not the authored base', () => {
		const base = metric([0.6, 0.6], 0.4, [0, 0]);
		const start = alignment(1, 0.3, [0.5, 0.5]);
		const k: [number, number] = [0, 0];
		const at = tileToUv(k, samplingOfAlignment(base, start));
		const next = turnAlignmentBy({ base, alignment: start, lattice: k, handleUv: at, deltaRad: Math.PI / 12 });
		// 0.4 + 0.3 + 15° = 55.03°, which snaps to 60°.
		expect(samplingOfAlignment(base, next).rotation).toBeCloseTo(Math.PI / 3, 9);
	});

	it('sets the effective tile size while keeping the held handle on its corner', () => {
		const base = metric([0.6, 0.6], 0, [0, 0]);
		const start = alignment(1, 0.2, [0.5, 0.5]);
		const k: [number, number] = [2, 2];
		const at = tileToUv(k, samplingOfAlignment(base, start));
		const next = scaleAlignmentAbout({ base, alignment: start, lattice: k, handleUv: at, tileMeters: 0.3 })!;
		expect(next.scale).toBeCloseTo(2, 12);
		const s = samplingOfAlignment(base, next);
		expect(s.tileMeters[0]).toBeCloseTo(0.3, 12);
		const t = uvToTile(at, s);
		expect(Math.abs(t[0] - Math.round(t[0]))).toBeLessThan(1e-5);
		expect(scaleAlignmentAbout({ base, alignment: start, lattice: k, handleUv: at, tileMeters: 0.01 })).toBeNull();
	});

	it('places a lattice point at an exact uv', () => {
		const base = metric([0.5, 0.5], 0.2, [0.1, 0.1]);
		const next = placingAlignment({ base, scale: 1.5, angle: 1.1, lattice: [3, 2], uv: [1.25, 0.4], fine: true });
		const s = samplingOfAlignment(base, next);
		const t = uvToTile([1.25, 0.4], s);
		// Phase is tile-modular: whole-tile shifts are the same pattern; a 1 mm snap is 0.002 tiles here.
		expect(Math.abs(t[0] - Math.round(t[0]))).toBeLessThan(0.005);
		expect(Math.abs(t[1] - Math.round(t[1]))).toBeLessThan(0.005);
	});

	it('inverts the screen Jacobian, including a mirrored (back-side) chart', () => {
		const front = { du: [80, 0] as const, dv: [0, -80] as const };
		expect(screenToUvDelta(front, [40, -20])).toEqual([0.5, 0.25]);
		const back = { du: [-80, 0] as const, dv: [0, -80] as const };
		expect(screenToUvDelta(back, [40, 0])).toEqual([-0.5, -0]);
		expect(screenToUvDelta({ du: [1, 1], dv: [2, 2] }, [1, 0])).toBeNull();
	});

	it('takes a wall-side chart whole from the Layout basis: u along the side, v up from the base', () => {
		const basis: MetricSurfaceBasis = {
			...floorBasis(0, 0, 4, 0, 3),
			surface: { kind: 'wall-side', wallId: 'w', side: 'left' },
			chart: 'wall-side',
			origin: [0.9, 0.5, 2],
			uAxis: [0, 0, 1],
			vAxis: [0, 1, 0],
			uMeters: [0, 3],
			vMeters: [0, 3],
			baseY: 0.5
		};
		const chart = chartOfBasis(basis);
		expect(chartToWorld(chart, [0, 0])).toEqual([0.9, 0.5, 2]);
		expect(chartToWorld(chart, [3, 3])).toEqual([0.9, 3.5, 5]);
		expect(chart.vMax).toBe(3);
	});

	it('charts a floor as u = x, v = −z', () => {
		const chart = floorChart(0.1, -1, 2, 0, 4);
		expect([chart.uMin, chart.uMax, chart.vMin, chart.vMax]).toEqual([-1, 2, -4, -0]);
		expect(chartToWorld(chart, [2, -4])).toEqual([2, 0.1, 4]);
	});
});

describe('Align framing inside the chrome-free region', () => {
	const canvas = { width: 1440, height: 836 };
	const region = { x: 320, y: 71, width: 760, height: 520 };

	function projectOrtho(target: readonly number[], right: readonly number[], up: readonly number[], scale: number, p: readonly number[]) {
		const d = [p[0]! - target[0]!, p[1]! - target[1]!, p[2]! - target[2]!];
		return [
			canvas.width / 2 + scale * (d[0]! * right[0]! + d[1]! * right[1]! + d[2]! * right[2]!),
			canvas.height / 2 - scale * (d[0]! * up[0]! + d[1]! * up[1]! + d[2]! * up[2]!)
		];
	}

	it('centres an angled wall in the region at the fitting scale through camera-core face', () => {
		const look: [number, number, number] = [-Math.SQRT1_2, 0, -Math.SQRT1_2];
		const axes = faceScreenAxes(look);
		const center: [number, number, number] = [3, 1.4, 2];
		const f = regionFraming({ center, ...axes, surfaceMeters: [5, 2.8], canvas, region })!;
		expect(f.scale).toBeCloseTo(Math.min(760 / 5, 520 / 2.8), 9);
		const c = projectOrtho(f.target, axes.right, axes.up, f.scale, center);
		expect(c[0]).toBeCloseTo(region.x + region.width / 2, 6);
		expect(c[1]).toBeCloseTo(region.y + region.height / 2, 6);
		const pose = facePoseFromBounds({ bounds: faceBoundsOf(f, axes.right), look, rect: { left: 0, top: 0, devicePixelRatio: 1, ...canvas }, paddingFraction: 0 })!;
		expect(pose.targetPlaneHeightMeters).toBeCloseTo(canvas.height / f.scale, 6);
		expect(pose.target[0]).toBeCloseTo(f.target[0], 9);
		expect(pose.target[1]).toBeCloseTo(f.target[1], 9);
		expect(pose.target[2]).toBeCloseTo(f.target[2], 9);
	});

	it('uses the Plan reading axes at a quarter-snapped azimuth', () => {
		expect(planScreenAxes(0).right).toEqual([1, 0, -0]);
		expect(planScreenAxes(0).up).toEqual([-0, 0, -1]);
		const quarter = planScreenAxes(Math.PI / 2 + 0.2);
		expect(quarter.right[2]).toBeCloseTo(-1, 9);
		expect(quarter.up[0]).toBeCloseTo(-1, 9);
		const f = regionFraming({ center: [2, 0, 3], ...planScreenAxes(0), surfaceMeters: [4, 3], canvas, region })!;
		const b = planFitBoundsOf(f);
		// camera-core Plan fit: height = max(depth, width / aspect) with padding 0.
		const width = b.max[0] - b.min[0];
		const depth = b.max[2] - b.min[2];
		expect(Math.max(depth, width / (canvas.width / canvas.height))).toBeCloseTo(canvas.height / f.scale, 9);
	});

	it('pins the lane constants to the shell tokens', () => {
		const css = readFileSync(resolve(__dirname, '../../../../src/lib/design/presentation-tokens.css'), 'utf8');
		expect(css).toContain(`--shell-index-width: ${ALIGN_INDEX_LANE_PX}px;`);
		expect(css).toContain(`--shell-card-width: ${ALIGN_CARD_COVER_PX - 10}px;`);
	});
});

describe('Align readout', () => {
	const tile: [number, number] = [1, 1];
	it('reads the handle in metres right and up from the seen bottom-left, wrapped into one tile', () => {
		// A wall side whose u runs left to right: bottom-left (0,0), right (5.5,0), up (0,3).
		const seen = { origin: [0, 0] as const, right: [5.5, 0] as const, up: [0, 3] as const };
		// Pattern moved 0.5 m right and 0.25 m up: the readout is that move, not the raw offset (0.5, 0.75).
		const s = samplingOf({ kind: 'target', metric: { tileMeters: [1, 1], rotation: 0, offset: [0.5, 0.75] } } as never, [1, 1]);
		const corner = handleLattice({ origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 1, 0], uvMeters: [1, 1], uMin: 0, uMax: 5.5, vMin: 0, vMax: 3 }, s, [0, 0]);
		const read = handleMetersOf(corner.uv, seen, [1, 1], tile);
		expect(read[0]).toBeCloseTo(0.5, 9);
		expect(read[1]).toBeCloseTo(0.25, 9);
	});

	it('reads → as screen-right when u runs leftward on the seen side', () => {
		const seen = { origin: [5.5, 0] as const, right: [0, 0] as const, up: [5.5, 3] as const };
		expect(handleMetersOf([5.2, 0.4], seen, [1, 1], tile).map((v) => Number(v.toFixed(9)))).toEqual([0.3, 0.4]);
		expect(handleMetersOf([5.5, 1], seen, [1, 1], tile)).toEqual([0, 0]);
	});
});
