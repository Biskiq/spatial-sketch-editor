/**
 * G2 · the shared evaluated pane admission.
 *
 * These are the exact inputs playback and V1 evaluate: world points and triangle
 * indices. The cases pin the refusal contract — planar sheet, bent sheet, slab,
 * coplanar overlap — and, equally, that distinct parallel interfaces and
 * disjoint coplanar panes stay qualified.
 */
import { describe, expect, it } from 'vitest';
import { PerspectiveCamera } from 'three';
import {
	evaluatePaneGeometry,
	findPaneOverlaps,
	projectedPaneOverlap,
	type PaneQualified,
} from '$lib/render/optical/pane-admission';

function quad(
	z: number,
	minX = -1,
	maxX = 1,
	minY = -1,
	maxY = 1,
	bend = 0,
): { points: number[]; triangles: number[] } {
	return {
		points: [
			minX, minY, z,
			maxX, minY, z,
			maxX, maxY, z + bend,
			minX, maxY, z,
		],
		triangles: [0, 1, 2, 0, 2, 3],
	};
}

function slab(z: number, thickness: number) {
	const front = quad(z);
	const back = quad(z + thickness);
	const offset = front.points.length / 3;
	return {
		points: [...front.points, ...back.points],
		triangles: [
			...front.triangles,
			...back.triangles.map((index) => index + offset).reverse(),
		],
	};
}

const qualified = (input: { points: number[]; triangles: number[] }) => {
	const admission = evaluatePaneGeometry(input.points, input.triangles);
	expect(admission.status).toBe('qualified');
	return admission as PaneQualified;
};

describe('the evaluated pane admission', () => {
	it('accepts one planar sheet and orients its normal canonically', () => {
		const admission = qualified(quad(0));
		expect(Math.abs(admission.plane.normal[2])).toBeCloseTo(1, 12);
		expect(admission.plane.constant).toBeCloseTo(0, 12);
		expect(admission.area).toBeCloseTo(4, 12);
		// Canonical sign: +z for a plane whose normal could be either way.
		expect(admission.plane.normal[2]).toBeCloseTo(1, 12);
	});

	it('uses the shared `n · x + constant = 0` plane convention', () => {
		const admission = qualified(quad(-1.2));
		expect(admission.plane.normal[2]).toBeCloseTo(1, 6);
		expect(admission.plane.constant).toBeCloseTo(1.2, 5);
	});

	it('refuses a bent sheet instead of fitting its first triangle', () => {
		const bent = quad(0, -1, 1, -1, 1, 0.5);
		const admission = evaluatePaneGeometry(bent.points, bent.triangles);
		expect(admission.status).toBe('refused');
		if (admission.status === 'refused') expect(admission.reason).toBe('nonplanar');
	});

	it('refuses a thick interface (two parallel faces) as one occurrence', () => {
		const admission = evaluatePaneGeometry(slab(0, 0.02).points, slab(0, 0.02).triangles);
		expect(admission.status).toBe('refused');
		if (admission.status === 'refused') expect(admission.reason).toBe('thick');
	});

	it('keeps two distinct parallel panes qualified; each is its own interface', () => {
		const front = qualified(quad(0));
		const back = qualified(quad(-0.01));
		expect(front.plane.constant).not.toBeCloseTo(back.plane.constant, 6);
		expect(findPaneOverlaps([front, back]).size).toBe(0);
	});

	it('refuses both panes when their footprints overlap on one plane', () => {
		const a = qualified(quad(0, -1, 1, -1, 1));
		const b = qualified(quad(0, 0, 2, 0, 2));
		const overlaps = findPaneOverlaps([a, b]);
		expect([...overlaps].sort()).toEqual([0, 1]);
	});

	it('keeps disjoint coplanar panes qualified', () => {
		const a = qualified(quad(0, -3, -1, -1, 1));
		const b = qualified(quad(0, 1, 3, -1, 1));
		expect(findPaneOverlaps([a, b]).size).toBe(0);
	});

	it('compares a rotated plane footprint on the shared plane', () => {
		// Two unit squares on z = 0; the second is rotated 45° about the normal.
		const a = qualified(quad(0));
		const rotated = {
			points: [
				0, -Math.SQRT2, 0,
				Math.SQRT2, 0, 0,
				0, Math.SQRT2, 0,
				-Math.SQRT2, 0, 0,
			],
			triangles: [0, 1, 2, 0, 2, 3],
		};
		const b = qualified(rotated);
		expect([...findPaneOverlaps([a, b])].sort()).toEqual([0, 1]);
	});

	it('refuses an empty or degenerate surface', () => {
		expect(evaluatePaneGeometry([], [])).toEqual({ status: 'refused', reason: 'nonplanar' });
		expect(evaluatePaneGeometry([0, 0, 0, 1, 0, 0, 2, 0, 0], [0, 1, 2])).toEqual({
			status: 'refused',
			reason: 'nonplanar',
		});
	});
});


describe('projected pane footprint overlap', () => {
	function plane(z: number, x = 0): PaneQualified {
		const geometry = quad(z, x - 1, x + 1);
		const result = evaluatePaneGeometry(geometry.points, geometry.triangles);
		if (result.status !== 'qualified') throw new Error('fixture pane is not qualified');
		return result;
	}
	function projection(): number[] {
		const camera = new PerspectiveCamera(50, 1, 0.1, 20);
		camera.position.set(0, 0, 5);
		camera.lookAt(0, 0, 0);
		camera.updateMatrixWorld(true);
		return camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse).elements;
	}
	it('refuses two distinct planes that cover the same pixels', () => {
		expect(projectedPaneOverlap(projection(), plane(0), plane(-1))).toBe(true);
	});
	it('admits two distinct planes with disjoint projections', () => {
		expect(projectedPaneOverlap(projection(), plane(0), plane(-1, 6))).toBe(false);
	});
	it('ignores a pane behind the presenting camera', () => {
		expect(projectedPaneOverlap(projection(), plane(0), plane(6))).toBe(false);
	});
	it('ignores a projected overlap entirely outside the viewport', () => {
		expect(projectedPaneOverlap(projection(), plane(0, 20), plane(-1, 20))).toBe(false);
	});
	it('leaves coplanar panes to the coplanar admission', () => {
		expect(projectedPaneOverlap(projection(), plane(0), plane(0, 0.5))).toBe(false);
	});
});
