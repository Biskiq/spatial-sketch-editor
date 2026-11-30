/**
 * SL1 tests 1 and 1b: the typed cut and the r187 clipping-sign mirror.
 *
 * 1b is the sign guard that runs in every lane. Three's clipping rule is read from
 * the installed r187 chunks, and then the very same expression is evaluated on the
 * CPU in view space for `stage-clip`'s planes. A three upgrade that flips the rule
 * fails here rather than in a browser.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { Matrix4, PerspectiveCamera, Plane, Vector3 } from 'three';
import {
	createViewportCameraState,
	evaluateViewport,
	facePoseFromBounds,
	projectWorld,
	type ViewportRect
} from '@portfolio/camera-core/viewport';
import {
	hiddenPiecesOf,
	pieceContains,
	planOverridesOf,
	resolveSlice,
	sectionParametersOf,
	sliceDepthItems,
	sliceHides,
	type SliceReading
} from '$lib/authoring/stage/slice/slice-cut';
import {
	createStageClip,
	STAGE_CLIP_PLANE_COUNT
} from '$lib/authoring/stage/slice/stage-clip';
import { PLAN_DEFAULT_DEPTH_METERS } from '$lib/authoring/stage/plan-parameters';
import type { StageHorizonTick } from '$lib/authoring/stage/stage-height-sheet';

const LEVEL_TO_FLOOR: Extract<SliceReading, { kind: 'level' }> = { kind: 'level', depth: { kind: 'to-floor' } };
const levelBelow = (meters: number): Extract<SliceReading, { kind: 'level' }> => ({
	kind: 'level',
	depth: { kind: 'below', meters }
});

/** Narrowed so SL1 expectations stay readable while the union grows. */
function resolveLevel(
	reading: Extract<SliceReading, { kind: 'level' }>,
	input: { readonly sheetHeight: number; readonly datumMeters: number }
) {
	const resolved = resolveSlice(reading, input);
	if (resolved.kind !== 'level') throw new Error('expected a Level reading');
	return resolved;
}

describe('resolveSlice', () => {
	it('puts the plane at the Sheet height above the datum', () => {
		expect(resolveLevel(LEVEL_TO_FLOOR, { sheetHeight: 1.2, datumMeters: 0 })).toEqual({
			kind: 'level',
			cutY: 1.2,
			lowerY: null
		});
		const offset = resolveLevel(LEVEL_TO_FLOOR, { sheetHeight: 1.2, datumMeters: 0.6 });
		expect(offset.cutY).toBeCloseTo(1.8, 12);
		expect(offset.lowerY).toBeNull();
	});

	it('turns a finite depth into a lower bound that travels with the cut', () => {
		expect(resolveLevel(levelBelow(0.7), { sheetHeight: 1.2, datumMeters: 0 })).toEqual({
			kind: 'level',
			cutY: 1.2,
			lowerY: 0.5
		});
	});

	it('normalises a lower bound at or under the datum to none', () => {
		expect(resolveLevel(levelBelow(1.2), { sheetHeight: 1.2, datumMeters: 0 }).lowerY).toBeNull();
		expect(resolveLevel(levelBelow(9), { sheetHeight: 1.2, datumMeters: 0 }).lowerY).toBeNull();
	});

	it('treats a non-distance as To the floor', () => {
		expect(resolveLevel(levelBelow(Number.POSITIVE_INFINITY), { sheetHeight: 1, datumMeters: 0 }).lowerY).toBeNull();
		expect(resolveLevel(levelBelow(0), { sheetHeight: 1, datumMeters: 0 }).lowerY).toBeNull();
		expect(resolveLevel(levelBelow(-2), { sheetHeight: 1, datumMeters: 0 }).lowerY).toBeNull();
	});
});

describe('hidden pieces and sliceHides', () => {
	const resolved = { kind: 'level' as const, cutY: 1.2, lowerY: 0.5 };

	it('is two convex pieces separated by the visible band', () => {
		expect(hiddenPiecesOf(resolved).map((piece) => piece.kind)).toEqual(['above', 'below']);
		expect(hiddenPiecesOf({ kind: 'level', cutY: 1.2, lowerY: null }).map((piece) => piece.kind)).toEqual([
			'above'
		]);
	});

	it('hides above the cut and below the bound, and keeps the band inclusive', () => {
		expect(sliceHides(resolved, 0, 1.21, 0)).toBe(true);
		expect(sliceHides(resolved, 0, 1.2, 0)).toBe(false);
		expect(sliceHides(resolved, 0, 1.0, 0)).toBe(false);
		expect(sliceHides(resolved, 0, 0.5, 0)).toBe(false);
		expect(sliceHides(resolved, 0, 0.49, 0)).toBe(true);
		// A tolerance above the offset reads the boundary as shown.
		expect(sliceHides(resolved, 0, 1.21, 0, 0.05)).toBe(false);
		expect(pieceContains({ kind: 'above', cutY: 1.2 }, 1.2)).toBe(false);
	});

	it('hides everything above a To-the-floor cut and nothing below it', () => {
		const floor = resolveLevel(LEVEL_TO_FLOOR, { sheetHeight: 1.2, datumMeters: 0 });
		expect(sliceHides(floor, 0, 5, 0)).toBe(true);
		expect(sliceHides(floor, 0, 0, 0)).toBe(false);
		expect(sliceHides(floor, 0, -3, 0)).toBe(false);
	});
});

describe('planOverridesOf', () => {
	it('keeps Plan’s own default depth for To the floor', () => {
		expect(planOverridesOf({ kind: 'level', cutY: 1.2, lowerY: null })).toEqual({
			depthMeters: PLAN_DEFAULT_DEPTH_METERS
		});
	});

	it('narrows Plan to the band a finite depth shows', () => {
		expect(planOverridesOf({ kind: 'level', cutY: 1.2, lowerY: 0.5 })).toEqual({
			depthMeters: 0.7
		});
	});
});

describe('sliceDepthItems', () => {
	const tick = (heightMeters: number, label: string): StageHorizonTick => ({
		kind: 'surface',
		heightMeters,
		worldElevationMeters: heightMeters,
		label,
		levelId: 'floor',
		owners: [{ levelId: 'floor', name: 'Floor', heightMeters }]
	});
	const ticks = [tick(0, 'Floor'), tick(0.9, 'Sill'), tick(1.2, 'Head'), tick(2.1, 'Lintel')];

	it('offers To the floor and only ticks strictly below the cut', () => {
		const items = sliceDepthItems({ reading: LEVEL_TO_FLOOR, sheetHeightMeters: 1.2, ticks });
		expect(items.map((item) => (item.kind === 'to-floor' ? item.label : item.label))).toEqual([
			'To the floor',
			'Sill'
		]);
		expect(items[0]!.checked).toBe(true);
		expect(items[1]!.kind === 'below' && items[1]!.meters).toBeCloseTo(0.3, 9);
	});

	it('checks the live depth and never offers a disabled row', () => {
		const items = sliceDepthItems({ reading: levelBelow(0.3), sheetHeightMeters: 1.2, ticks });
		expect(items[0]!.checked).toBe(false);
		expect(items.find((item) => item.kind === 'below')!.checked).toBe(true);
		expect(items.every((item) => item.label.length > 0)).toBe(true);
	});
});

describe('sectionParametersOf — the live drawn Slice as layout.section@1', () => {
	it('keeps the datum, half length, depth and plan line', () => {
		const resolved = resolveSlice(
			{ kind: 'drawn', start: [0, 0], end: [4, 0], hidden: 'left', depthMeters: 6 },
			{ sheetHeight: 0, datumMeters: 2.5 }
		);
		if (resolved.kind !== 'drawn') throw new Error('expected a drawn reading');
		const parameters = sectionParametersOf(resolved);
		expect(parameters).not.toBeNull();
		expect(parameters!.origin).toEqual([2, 0]);
		expect(parameters!.datumMeters).toBeCloseTo(2.5, 12);
		expect(parameters!.halfLength).toBeCloseTo(2, 12);
		expect(parameters!.depthMeters).toBeCloseTo(6, 12);
		expect(parameters!.normal[0]).toBeCloseTo(resolved.hiddenNormal[0], 12);
		expect(parameters!.normal[1]).toBeCloseTo(resolved.hiddenNormal[2], 12);
		// along = (n_z, -n_x): the faced view's plan screen-right.
		expect(parameters!.along[0]).toBeCloseTo(resolved.hiddenNormal[2], 12);
		expect(parameters!.along[1]).toBeCloseTo(-resolved.hiddenNormal[0], 12);
	});
	it('Flip reverses along and the normal, keeping the same L_epsilon', () => {
		const reading = { kind: 'drawn' as const, start: [0, 0] as const, end: [4, 0] as const, depthMeters: 6 };
		const left = resolveSlice({ ...reading, hidden: 'left' }, { sheetHeight: 0, datumMeters: 0 });
		const right = resolveSlice({ ...reading, hidden: 'right' }, { sheetHeight: 0, datumMeters: 0 });
		if (left.kind !== 'drawn' || right.kind !== 'drawn') throw new Error('expected drawn');
		const a = sectionParametersOf(left)!;
		const b = sectionParametersOf(right)!;
		expect(a.origin).toEqual(b.origin);
		expect(a.along[0]).toBeCloseTo(-b.along[0], 12);
		expect(a.along[1]).toBeCloseTo(-b.along[1], 12);
		expect(a.normal[0]).toBeCloseTo(-b.normal[0], 12);
		expect(a.normal[1]).toBeCloseTo(-b.normal[1], 12);
	});
	it('a Level reading has no Section parameters', () => {
		expect(sectionParametersOf(resolveLevel(LEVEL_TO_FLOOR, { sheetHeight: 1.2, datumMeters: 0 }))).toBeNull();
	});
});

describe('N16/F35 — Section along is Camera screen-right', () => {
	const RECT: ViewportRect = { left: 0, top: 0, width: 900, height: 600, devicePixelRatio: 1 };
	const BOUNDS: { min: [number, number, number]; max: [number, number, number] } = {
		min: [-2, 0, -2],
		max: [2, 3, 2]
	};

	it('projects +u right and +v up at eight headings on both sides', () => {
		for (let heading = 0; heading < 8; heading += 1) {
			const angle = (heading * Math.PI) / 4;
			const dx = Math.cos(angle);
			const dz = Math.sin(angle);
			for (const hidden of ['left', 'right'] as const) {
				const resolved = resolveSlice(
					{
						kind: 'drawn',
						start: [-5 * dx, -5 * dz],
						end: [5 * dx, 5 * dz],
						hidden,
						depthMeters: 4
					},
					{ sheetHeight: 0, datumMeters: 1 }
				);
				if (resolved.kind !== 'drawn') throw new Error('expected drawn');
				const parameters = sectionParametersOf(resolved);
				expect(parameters).not.toBeNull();
				const pose = facePoseFromBounds({
					bounds: BOUNDS,
					look: [
						-resolved.hiddenNormal[0],
						-resolved.hiddenNormal[1],
						-resolved.hiddenNormal[2]
					],
					rect: RECT
				});
				if (pose === null) throw new Error('camera-core refused the faced pose');
				const state = createViewportCameraState({
					outputId: 'section-n16',
					sessionEpoch: 'session-n16',
					sourceRevision: 'content-n16',
					reading: '3d',
					pose,
					sceneRadiusMeters: 4
				});
				const evaluated = evaluateViewport(state, RECT, 0, 1);
				if (evaluated.kind !== 'evaluated') throw new Error(evaluated.reason);
				const projection = evaluated.evaluation;
				const project = (point: readonly [number, number, number]) => {
					const result = projectWorld(point, projection, projection.token);
					if (result.kind !== 'projected') throw new Error(result.message);
					return result.css;
				};
				const origin: [number, number, number] = [
					parameters!.origin[0],
					parameters!.datumMeters,
					parameters!.origin[1]
				];
				const along: [number, number, number] = [
					origin[0] + parameters!.along[0],
					origin[1],
					origin[2] + parameters!.along[1]
				];
				const up: [number, number, number] = [origin[0], origin[1] + 1, origin[2]];
				const o = project(origin);
				const u = project(along);
				const v = project(up);
				expect(u[0], `heading ${heading}, ${hidden}`).toBeGreaterThan(o[0]);
				expect(v[1], `heading ${heading}, ${hidden}`).toBeLessThan(o[1]);
			}
		}
	});
});

describe('the drawn arm has a finite depth, never To the floor', () => {
	it('accepts the finite segment arm', () => {
		const drawn: SliceReading = { kind: 'drawn', start: [0, 0], end: [1, 0], hidden: 'left', depthMeters: 1 };
		expect(drawn).toBeDefined();
	});

	it('rejects a drawn arm that names To the floor', () => {
		// @ts-expect-error — a drawn arm has no `depth` reading, only depthMeters.
		const drawn: SliceReading = { kind: 'drawn', start: [0, 0], end: [1, 0], hidden: 'left', depth: { kind: 'to-floor' } };
		expect(drawn).toBeDefined();
	});
});

/** The installed r187 chunk text, read once. */
function chunk(source: string, name: string): string {
	const require = createRequire(import.meta.url);
	const path = require.resolve(`three/src/renderers/shaders/ShaderChunk/${name}.glsl.js`);
	return readFileSync(path, 'utf8').replaceAll('\\n', '\n');
}

describe('r187 clipping sign mirror (test 1b)', () => {
	it('reads the installed clipping rule', () => {
		const vertex = chunk('three', 'clipping_planes_vertex');
		expect(vertex).toContain('vClipPosition = - mvPosition.xyz;');
		const fragment = chunk('three', 'clipping_planes_fragment');
		expect(fragment).toContain('dot( vClipPosition, plane.xyz ) > plane.w');
	});

	it('keeps lowerY ≤ y ≤ cutY on the CPU, in view space, for a real camera', () => {
		const clip = createStageClip();
		expect(clip.planes).toHaveLength(STAGE_CLIP_PLANE_COUNT);
		clip.apply({ kind: 'level', cutY: 1.2, lowerY: 0.5 });

		const camera = new PerspectiveCamera(50, 1.6, 0.1, 100);
		camera.position.set(3.2, 4.1, 6.4);
		camera.lookAt(1, 0.7, 0);
		camera.updateMatrixWorld(true);

		// `WebGLClipping.projectPlanes`: the plane is transformed to view space and
		// uploaded as (normal, constant), which is exactly `Plane.applyMatrix4`.
		// Recomputed per call: `apply` mutates the shared planes in place, so a view-space
		// snapshot taken once would go stale the moment a different reading is applied.
		const viewPlanes = (): Plane[] =>
			clip.planes.map((plane) => plane.clone().applyMatrix4(camera.matrixWorldInverse));
		const discarded = (point: Vector3): boolean => {
			// The vertex chunk negates the view position; the fragment then discards
			// where dot(vClipPosition, plane.xyz) > plane.w.
			const vClipPosition = point.clone().applyMatrix4(camera.matrixWorldInverse).negate();
			return viewPlanes().some((plane) => {
				const dot =
					vClipPosition.x * plane.normal.x +
					vClipPosition.y * plane.normal.y +
					vClipPosition.z * plane.normal.z;
				return dot > plane.constant;
			});
		};

		// A micron inside the band: a point exactly on a plane is float-ambiguous in
		// both the CPU test and the GPU's signed distance, so the band is asserted with
		// a margin rather than on its own boundary.
		expect(discarded(new Vector3(0, 0.49, 0))).toBe(true);
		expect(discarded(new Vector3(0, 0.5 + 1e-6, 0))).toBe(false);
		expect(discarded(new Vector3(0, 1.2 - 1e-6, 0))).toBe(false);
		expect(discarded(new Vector3(0, 1.21, 0))).toBe(true);

		// To the floor: the lower plane is a no-op, so nothing below the cut is lost.
		clip.apply({ kind: 'level', cutY: 1.2, lowerY: null });
		for (const y of [-5, 0, 1.2]) expect(discarded(new Vector3(0, y, 0))).toBe(false);
		expect(discarded(new Vector3(0, 40, 0))).toBe(true);

		// No Slice: both planes keep everything.
		clip.apply(null);
		for (const y of [-500, 0, 1.2, 40, 900]) expect(discarded(new Vector3(0, y, 0))).toBe(false);
		expect(clip.planes.every((plane) => plane instanceof Plane)).toBe(true);
		void new Matrix4();
	});
});
