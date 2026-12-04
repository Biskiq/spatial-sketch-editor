// @vitest-environment jsdom
/**
 * SL3a — Face the drawn cut through the Slice host.
 *
 * The Camera authority is doubled at its one port so the test can watch the
 * intent, refuse it, and compare the restored standpoint by value. Slice and
 * Face stores, the face frame, the pill commands and both teardowns are the real
 * ones: this is the seam the route uses.
 *
 * What is pinned here cannot be seen from the Stage alone: that a first Face
 * captures the entry and every later Face keeps it, that Flip re-faces without
 * losing it, that a replaced cut still puts back to the first standpoint, that
 * Put back and Escape restore it exactly, that another Face reading takes the
 * key over, and that Preview and a lens change end both without moving the Camera.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
	createViewportCameraState,
	type ViewportCameraState
} from '@portfolio/camera-core/viewport';

import type { StageReadSnapshot } from '$lib/authoring/stage/accepted-read';
import { wallFace } from '$lib/authoring/layout/wall-face-store';
import type { WallFaceFrame } from '$lib/layout/wall-face';
import { SLICE_FACE_KEY } from '$lib/authoring/stage/slice/slice-face';
import { sliceReading } from '$lib/authoring/stage/slice/slice-reading.svelte';

import { mountSliceHost, type SliceFaceRoot } from './__fixtures__/slice-face-root.svelte';

const DATUM = 0.4;

/** A compiled World with a real vertical range, so Face frames more than the cut. */
const SNAPSHOT = {
	domain: {
		datumMeters: DATUM,
		geometry: {
			bounds: { min: [0, 0, 0], max: [8, 3.2, 8] }
		}
	}
} as unknown as StageReadSnapshot;

function cameraAt(
	target: [number, number, number],
	azimuthRadians = 0
): ViewportCameraState {
	return createViewportCameraState({
		outputId: 'output-slice-face',
		sessionEpoch: 'session-slice-face',
		sourceRevision: 'content-slice-face',
		reading: '3d',
		pose: {
			target,
			azimuthRadians,
			elevationRadians: 0.2,
			targetPlaneHeightMeters: 12
		},
		sceneRadiusMeters: 10
	});
}

type SliceHost = SliceFaceRoot['host'];

type Harness = {
	readonly root: SliceFaceRoot;
	readonly notices: string[];
	readonly faces: WallFaceFrame[];
	readonly restored: ViewportCameraState[];
	readonly camera: { current: ViewportCameraState; acceptFace: boolean; acceptPutBack: boolean };
	readonly pill: () => NonNullable<SliceHost['viewport']['slice']>;
};

let mounted: SliceFaceRoot | null = null;

function harness(): Harness {
	const notices: string[] = [];
	const faces: WallFaceFrame[] = [];
	const restored: ViewportCameraState[] = [];
	const camera = {
		current: cameraAt([4, 1.6, 4], 0.3),
		acceptFace: true,
		acceptPutBack: true
	};
	wallFace.setCameraPort({
		standpoint: () => camera.current,
		face: (frame) => {
			faces.push(frame);
			return camera.acceptFace;
		},
		putBack: (entry) => {
			restored.push(entry);
			return camera.acceptPutBack;
		}
	});
	const root = mountSliceHost({
		draw: {
			facade: () => null,
			evaluationId: () => null,
			renderedReading: () => null,
			eye: () => null,
			bounds: () => null,
			datumMeters: () => DATUM,
			notice: (message) => notices.push(message)
		},
		shell: {
			heightMeters: 1.2,
			heightLevelId: 'level-ground',
			heightTicks: [],
			activeWorldTool: 'slice',
			setActiveWorldTool: () => {}
		},
		evaluation: () => null,
		// A6's host owns the store; the test hands the same port down.
		face: {
			isActive: (wallId) => wallFace.isActive(wallId),
			face: (input) => wallFace.face(input),
			reframe: (input) => wallFace.reframe(input),
			putBack: (wallId) => wallFace.putBack(wallId),
			clear: () => wallFace.clear()
		},
		snapshot: SNAPSHOT
	});
	mounted = root;
	const pill = () => {
		const value = root.host.viewport.slice;
		if (value === null || value === undefined) throw new Error('the drawn pill did not render');
		return value;
	};
	return { root, notices, faces, restored, camera, pill };
}

/** One drawn cut on the datum, hiding its right side. */
function drawCut(start: readonly [number, number], end: readonly [number, number]): void {
	sliceReading.drawn({ start, end, hidden: 'right', depthMeters: 2 });
}

beforeEach(() => {
	wallFace.setCameraPort(null);
	wallFace.clear();
	sliceReading.clear();
});

afterEach(() => {
	mounted?.dispose();
	mounted = null;
	wallFace.setCameraPort(null);
	wallFace.clear();
	sliceReading.clear();
});

describe('SL3a — Face the drawn cut', () => {
	it('captures the entry on the first Face and keeps it on every later one', () => {
		const { root, camera, faces, restored, pill } = harness();
		drawCut([-2, 0], [2, 0]);
		root.flush();
		const entry = camera.current;

		pill().onFace?.();
		expect(faces).toHaveLength(1);
		expect(faces[0]!.look).toEqual([0, 0, -1]);
		expect(faces[0]!.bounds.min).toEqual([-2, 0, 0]);
		expect(faces[0]!.bounds.max).toEqual([2, 3.2, 0]);
		expect(wallFace.isActive(SLICE_FACE_KEY)).toBe(true);

		// The creator orbits: a later Face must reframe onto the same entry, not
		// capture the new standpoint as its own.
		camera.current = cameraAt([-6, 2, 7], 2.4);
		pill().onFace?.();
		expect(faces).toHaveLength(2);

		root.host.putBack();
		expect(restored).toEqual([entry]);
		expect(sliceReading.reading).toBeNull();
		expect(wallFace.isActive(SLICE_FACE_KEY)).toBe(false);
	});

	it('re-faces from the other side on Flip without losing the entry', () => {
		const { root, camera, faces, restored, pill } = harness();
		drawCut([-2, 0], [2, 0]);
		root.flush();
		const entry = camera.current;
		pill().onFace?.();
		const before = faces.at(-1)!;

		pill().onFlip?.();
		root.flush();
		expect(faces).toHaveLength(2);
		const after = faces.at(-1)!;
		expect(after.look[0]).toBeCloseTo(-before.look[0], 12);
		expect(after.look[2]).toBeCloseTo(-before.look[2], 12);
		expect(sliceReading.reading).toMatchObject({ kind: 'drawn', hidden: 'left' });

		root.host.putBack();
		expect(restored).toEqual([entry]);
	});

	it('keeps the entry when the drawn cut is replaced', () => {
		const { root, camera, faces, restored, pill } = harness();
		drawCut([-2, 0], [2, 0]);
		root.flush();
		const entry = camera.current;
		pill().onFace?.();

		// A second gesture replaces the one drawn reading; Face follows the new cut.
		camera.current = cameraAt([1, 1.5, 9], 0.8);
		drawCut([0, -3], [3, 2]);
		root.flush();
		pill().onFace?.();
		expect(faces).toHaveLength(2);
		expect(faces.at(-1)!.bounds.min[0]).toBe(0);
		expect(faces.at(-1)!.bounds.max[0]).toBe(3);

		root.host.putBack();
		expect(restored).toEqual([entry]);
	});

	it('puts back the exact entry standpoint once the cut is faced', () => {
		const { root, camera, restored, pill } = harness();
		drawCut([0, 0], [4, 0]);
		root.flush();
		const entry = camera.current;
		pill().onFace?.();

		// Escape's last rung is the same function the pill's Put back calls.
		root.host.putBack();
		expect(restored).toHaveLength(1);
		expect(restored[0]).toEqual(entry);
		expect(JSON.stringify(restored[0])).toBe(JSON.stringify(entry));
		expect(sliceReading.reading).toBeNull();
	});

	it('leaves another Face reading alone when the Slice is put back', () => {
		const { root, camera, restored, pill } = harness();
		drawCut([-2, 0], [2, 0]);
		root.flush();
		pill().onFace?.();

		// A6's Face this wall replaces the one reading, and owns its standpoint.
		const other: WallFaceFrame = {
			bounds: { min: [0, 0, 0], max: [4, 3, 0.2] },
			look: [0, 0, -1]
		};
		expect(wallFace.face({ wallId: 'wall-1', frame: other }).kind).toBe('applied');
		const wallEntry = camera.current;
		expect(wallFace.isActive(SLICE_FACE_KEY)).toBe(false);

		root.host.putBack();
		// The Camera is not touched: the reading that would restore it is not the
		// Slice's any more.
		expect(restored).toEqual([]);
		expect(sliceReading.reading).toBeNull();
		expect(wallFace.isActive('wall-1')).toBe(true);
		expect(camera.current).toBe(wallEntry);
	});

	it('ends the drawn Face reading when Level replaces the cut, without a Camera move', () => {
		const { root, camera, faces, restored, pill } = harness();
		drawCut([-2, 0], [2, 0]);
		root.flush();
		pill().onFace?.();
		const faced = camera.current;
		expect(wallFace.isActive(SLICE_FACE_KEY)).toBe(true);

		root.host.level();
		root.flush();
		expect(sliceReading.reading).toMatchObject({ kind: 'level' });
		// The standpoint belonged to the cut Level replaced: it ends with it.
		expect(wallFace.isActive(SLICE_FACE_KEY)).toBe(false);
		expect(wallFace.reading()).toBeNull();

		// Level's Put back ends the Slice and restores nothing stale.
		root.host.putBack();
		expect(restored).toEqual([]);
		expect(faces).toHaveLength(1);
		expect(sliceReading.reading).toBeNull();
		expect(camera.current).toBe(faced);
	});

	it('captures a fresh entry for the next drawn cut after Level replaced a faced one', () => {
		const { root, camera, faces, restored, pill } = harness();
		drawCut([-2, 0], [2, 0]);
		root.flush();
		pill().onFace?.();
		root.host.level();
		root.host.putBack();
		expect(restored).toEqual([]);

		// The next cut is a new subject, so its Face starts from where the creator is now.
		camera.current = cameraAt([9, 2, -3], 1.1);
		drawCut([0, -1], [3, 1]);
		root.flush();
		pill().onFace?.();
		expect(faces).toHaveLength(2);
		expect(wallFace.reading()?.entry).toEqual(camera.current);

		root.host.putBack();
		expect(restored).toEqual([camera.current]);
	});

	it('keeps another Face reading when Level replaces the drawn cut', () => {
		const { root, pill } = harness();
		drawCut([-2, 0], [2, 0]);
		root.flush();
		pill().onFace?.();
		expect(
			wallFace.face({
				wallId: 'wall-1',
				frame: { bounds: { min: [0, 0, 0], max: [4, 3, 0.2] }, look: [0, 0, -1] }
			}).kind
		).toBe('applied');

		root.host.level();
		root.flush();
		// Level replaced the cut, not the Wall's standpoint.
		expect(wallFace.isActive('wall-1')).toBe(true);
	});

	it('refuses a cut with no extent without touching the Camera', () => {
		const { root, notices, faces, restored, pill } = harness();
		// A zero-extent cut can reach the reading; it hides nothing, so Face must not
		// hand the Camera a point.
		sliceReading.drawn({ start: [-0.02, 0], end: [0.02, 0], hidden: 'right', depthMeters: 2 });
		root.flush();
		pill().onFace?.();
		expect(faces).toEqual([]);
		expect(restored).toEqual([]);
		expect(notices.at(-1)).toBe("This cut can't be faced from here.");
		expect(wallFace.reading()).toBeNull();
		expect(sliceReading.reading).not.toBeNull();
	});

	it('ends the cut and its Face reading when Preview opens, without a Camera call', () => {
		const { root, camera, faces, restored, pill } = harness();
		drawCut([-2, 0], [2, 0]);
		root.flush();
		const entry = camera.current;
		pill().onFace?.();
		const faceCount = faces.length;

		root.setPreviewing(true);
		root.flush();
		expect(sliceReading.reading).toBeNull();
		expect(wallFace.isActive(SLICE_FACE_KEY)).toBe(false);
		expect(faces).toHaveLength(faceCount);
		expect(restored).toEqual([]);
		expect(camera.current).toBe(entry);
	});

	it('ends the cut and its Face reading when the lens leaves World', () => {
		const { root, faces, restored, pill } = harness();
		drawCut([-2, 0], [2, 0]);
		root.flush();
		pill().onFace?.();
		const faceCount = faces.length;

		root.setLens('experience');
		root.flush();
		expect(sliceReading.reading).toBeNull();
		expect(wallFace.isActive(SLICE_FACE_KEY)).toBe(false);
		expect(faces).toHaveLength(faceCount);
		expect(restored).toEqual([]);
	});

	it('says so when the Camera refuses to face the cut', () => {
		const { root, camera, notices, pill } = harness();
		drawCut([-2, 0], [2, 0]);
		root.flush();
		camera.acceptFace = false;

		pill().onFace?.();
		expect(notices.at(-1)).toBe("This cut can't be faced from here.");
		expect(wallFace.isActive(SLICE_FACE_KEY)).toBe(false);
		expect(sliceReading.reading).not.toBeNull();
	});

	it('says so when the Camera refuses to return, and still puts the Slice away', () => {
		const { root, camera, notices, restored, pill } = harness();
		drawCut([-2, 0], [2, 0]);
		root.flush();
		pill().onFace?.();
		camera.acceptPutBack = false;

		root.host.putBack();
		expect(notices.at(-1)).toBe('The view could not return. The Slice is put away.');
		expect(restored).toHaveLength(1);
		expect(sliceReading.reading).toBeNull();
		// No stale reading is left behind for the next cut to reframe onto.
		expect(wallFace.reading()).toBeNull();
	});
});
