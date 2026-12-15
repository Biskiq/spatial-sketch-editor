/**
 * Shared geometry-only fixtures for G3 navigation witnesses. They build real
 * triangles and independent analytic casts (box / sphere) so table tests and
 * browser probes do not depend on production optics helpers.
 */
import { Box3, BoxGeometry, Ray, Sphere, SphereGeometry, Vector3, type BufferGeometry } from 'three';
import type { SolidExitCast, SolidExitTable, SolidExitTriangle } from '$lib/render/optics/solid-exit-table';
import { buildSolidExitTable } from '$lib/render/optics/solid-exit-table';
import { solidMedium } from '$lib/render/optical/solid-medium';

export type V3 = readonly [number, number, number];

export const testMedium = solidMedium({
	transmittance: [1, 1, 1],
	distance: 1,
	refraction: { kind: 'constant', ior: 1.5 },
	roughness: 0,
});

export function geometryTriangles(geometry: BufferGeometry): SolidExitTriangle[] {
	const g = geometry.index ? geometry.toNonIndexed() : geometry;
	const position = g.getAttribute('position');
	const normal = g.getAttribute('normal');
	const out: SolidExitTriangle[] = [];
	const read = (attr: typeof position | typeof normal | null, i: number): V3 =>
		attr
			? [attr.getX(i), attr.getY(i), attr.getZ(i)]
			: [0, 0, 1];
	for (let i = 0; i < position.count; i += 3) {
		const geom: V3 = (() => {
			const a = read(position, i);
			const b = read(position, i + 1);
			const c = read(position, i + 2);
			const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
			const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
			const cr: V3 = [
				ab[1]! * ac[2]! - ab[2]! * ac[1]!,
				ab[2]! * ac[0]! - ab[0]! * ac[2]!,
				ab[0]! * ac[1]! - ab[1]! * ac[0]!,
			];
			const l = Math.hypot(...cr);
			return l > 0 ? [cr[0] / l, cr[1] / l, cr[2] / l] : [0, 0, 1];
		})();
		out.push({
			a: read(position, i),
			b: read(position, i + 1),
			c: read(position, i + 2),
			na: normal ? read(normal, i) : geom,
			nb: normal ? read(normal, i + 1) : geom,
			nc: normal ? read(normal, i + 2) : geom,
		});
	}
	return out;
}

export function boxTriangles(min: V3, max: V3): SolidExitTriangle[] {
	const geometry = new BoxGeometry(
		max[0] - min[0],
		max[1] - min[1],
		max[2] - min[2],
	).toNonIndexed();
	const cx = (min[0] + max[0]) / 2;
	const cy = (min[1] + max[1]) / 2;
	const cz = (min[2] + max[2]) / 2;
	const pos = geometry.getAttribute('position');
	for (let i = 0; i < pos.count; i += 1) {
		pos.setXYZ(i, pos.getX(i) + cx, pos.getY(i) + cy, pos.getZ(i) + cz);
	}
	pos.needsUpdate = true;
	const triangles = geometryTriangles(geometry);
	geometry.dispose();
	return triangles;
}

export function boxCast(min: V3, max: V3): SolidExitCast {
	const box = new Box3(new Vector3(...min), new Vector3(...max));
	const eps = 1e-6;
	return (origin, direction, maxDistance) => {
		const ray = new Ray(new Vector3(...origin), new Vector3(...direction).normalize());
		const point = ray.intersectBox(box, new Vector3());
		if (!point) return null;
		const distance = point.distanceTo(ray.origin);
		if (!(distance > 0) || distance > maxDistance) return null;
		let normal: V3 = [0, 0, 1];
		let face = 4;
		if (Math.abs(point.x - min[0]!) < eps) {
			normal = [-1, 0, 0];
			face = 1;
		} else if (Math.abs(point.x - max[0]!) < eps) {
			normal = [1, 0, 0];
			face = 0;
		} else if (Math.abs(point.y - min[1]!) < eps) {
			normal = [0, -1, 0];
			face = 3;
		} else if (Math.abs(point.y - max[1]!) < eps) {
			normal = [0, 1, 0];
			face = 2;
		} else if (Math.abs(point.z - min[2]!) < eps) {
			normal = [0, 0, -1];
			face = 5;
		}
		return {
			distance,
			point: point.toArray() as V3,
			geometricNormal: normal,
			shadingNormal: normal,
			// BoxGeometry face order: +X, -X, +Y, -Y, +Z, -Z; two triangles per face.
			triangle: face * 2,
		};
	};
}

export function sphereTriangles(radius: number, widthSegments = 20, heightSegments = 14): SolidExitTriangle[] {
	const geometry = new SphereGeometry(radius, widthSegments, heightSegments);
	const triangles = geometryTriangles(geometry);
	geometry.dispose();
	return triangles;
}

export function sphereCast(radius: number): SolidExitCast {
	const sphere = new Sphere(new Vector3(0, 0, 0), radius);
	return (origin, direction, maxDistance) => {
		const ray = new Ray(new Vector3(...origin), new Vector3(...direction).normalize());
		// Sphere.intersectSphere returns the far intersection when origin is inside.
		const point = ray.intersectSphere(sphere, new Vector3());
		if (!point) return null;
		const distance = point.distanceTo(ray.origin);
		if (!(distance > 0) || distance > maxDistance) return null;
		const normal = point.clone().normalize().toArray() as V3;
		return {
			distance,
			point: point.toArray() as V3,
			geometricNormal: normal,
			shadingNormal: normal,
			triangle: 0,
		};
	};
}

export function buildBoxTable(
	mesh: string,
	min: V3,
	max: V3,
	medium = testMedium,
	materialIndices: readonly number[] = [0],
): SolidExitTable | null {
	return buildSolidExitTable({
		mesh,
		medium,
		materialIndices,
		bounds: { min, max },
		triangles: boxTriangles(min, max),
		cast: boxCast(min, max),
	});
}

export function buildSphereTable(
	mesh: string,
	radius: number,
	medium = testMedium,
): SolidExitTable | null {
	const min: V3 = [-radius, -radius, -radius];
	const max: V3 = [radius, radius, radius];
	return buildSolidExitTable({
		mesh,
		medium,
		materialIndices: [0],
		bounds: { min, max },
		triangles: sphereTriangles(radius),
		cast: sphereCast(radius),
	});
}
