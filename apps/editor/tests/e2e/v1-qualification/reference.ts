import { BackSide, FrontSide, Vector3, type Mesh, type Object3D } from 'three';
import type { Vec3 } from '$lib/render/atmosphere/types';

export type ReferenceHit = {
	mesh: Mesh;
	distance: number;
	face: number;
	group: number;
	slot: number;
	barycentric: Vec3;
	side: 'front' | 'back';
};

/** Exhaustive world-space reference using plane intersection and projected signed areas.
 * It reads draw buffers directly and shares neither traversal nor triangle intersection. */
export function exhaustive(root: Object3D, origin: Vec3, direction: Vec3, far = Infinity, inclusive = false) {
	root.updateMatrixWorld(true);
	const o = new Vector3().fromArray(origin);
	const d = new Vector3().fromArray(direction).normalize();
	const hits: ReferenceHit[] = [];
	root.traverse((object) => {
		const mesh = object as Mesh;
		if (!mesh.isMesh || !mesh.visible) return;
		const { index, drawRange, groups } = mesh.geometry;
		const position = mesh.geometry.getAttribute('position');
		const count = index?.count ?? position.count;
		const draws = Array.isArray(mesh.material) ? groups : [{ start: 0, count, materialIndex: 0 }];
		const reverse = mesh.matrixWorld.determinant() < 0 ? -1 : 1;
		draws.forEach((draw, group) => {
			const slot = draw.materialIndex ?? 0;
			const material = Array.isArray(mesh.material) ? mesh.material[slot] : mesh.material;
			if (!material?.visible) return;
			for (let i = Math.max(draw.start, drawRange.start); i + 2 < Math.min(count, draw.start + draw.count, drawRange.start + drawRange.count); i += 3) {
				const vertex = (offset: number) => new Vector3().fromBufferAttribute(position, index?.getX(i + offset) ?? i + offset).applyMatrix4(mesh.matrixWorld);
				const [a, b, c] = [vertex(0), vertex(1), vertex(2)];
				const ab = b.clone().sub(a);
				const ac = c.clone().sub(a);
				const n = ab.clone().cross(ac);
				const denom = n.dot(d);
				if (!denom) continue;
				const front = denom * reverse < 0;
				if (front ? material.side === BackSide : material.side === FrontSide) continue;
				const distance = n.dot(a.clone().sub(o)) / denom;
				if (distance < 0 || (inclusive ? distance > far : distance >= far)) continue;
				const p = d.clone().multiplyScalar(distance).add(o);
				const area = (u: Vector3, v: Vector3) => u.clone().sub(p).cross(v.clone().sub(p)).dot(n) / n.lengthSq();
				const barycentric: Vec3 = [area(b, c), area(c, a), area(a, b)];
				if (barycentric.some((value) => value < -1e-12)) continue;
				hits.push({ mesh, distance, face: i / 3, group: Array.isArray(mesh.material) ? group : -1, slot, barycentric,
					side: front ? 'front' : 'back' });
			}
		});
	});
	return hits.sort((a, b) => a.distance - b.distance || a.group - b.group || a.face - b.face);
}
