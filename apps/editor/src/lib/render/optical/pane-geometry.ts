/**
 * Evaluated world triangles for one pane occurrence.
 *
 * The raster stage and the V1 producer both read this helper, so they evaluate
 * the same vertices under the same world matrix. Instance transforms are the
 * caller's: `matrix` is the occurrence's full world matrix.
 */
import { Matrix4, type Mesh } from 'three';

export type WorldTriangles = {
	readonly points: Float32Array;
	readonly triangles: Uint32Array;
};

export function worldTriangles(mesh: Mesh, matrix: Matrix4 = mesh.matrixWorld): WorldTriangles | null {
	const geometry = mesh.geometry;
	const position = geometry.getAttribute('position');
	if (!position) return null;
	const index = geometry.getIndex();
	const count = index ? index.count : position.count;
	if (count < 3) return null;
	const points = new Float32Array(position.count * 3);
	const elements = matrix.elements;
	for (let vertex = 0; vertex < position.count; vertex += 1) {
		const x = position.getX(vertex);
		const y = position.getY(vertex);
		const z = position.getZ(vertex);
		points[vertex * 3] =
			elements[0]! * x + elements[4]! * y + elements[8]! * z + elements[12]!;
		points[vertex * 3 + 1] =
			elements[1]! * x + elements[5]! * y + elements[9]! * z + elements[13]!;
		points[vertex * 3 + 2] =
			elements[2]! * x + elements[6]! * y + elements[10]! * z + elements[14]!;
	}
	for (const value of points) if (!Number.isFinite(value)) return null;
	const triangles = new Uint32Array(Math.floor(count / 3) * 3);
	for (let i = 0; i < triangles.length; i += 1) {
		const vertex = index ? index.getX(i) : i;
		if (!(vertex >= 0 && vertex < position.count)) return null;
		triangles[i] = vertex;
	}
	return { points, triangles };
}
