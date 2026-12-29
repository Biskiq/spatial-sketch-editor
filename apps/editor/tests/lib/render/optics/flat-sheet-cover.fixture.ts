import { BufferAttribute, BufferGeometry } from 'three';

/** Rectangles `[x0, x1, z0, z1]` in one level plane, two triangles each. */
export function rectangles(rects: readonly (readonly [number, number, number, number])[]) {
	const at: number[] = [];
	for (const [x0, x1, z0, z1] of rects)
		at.push(x0, 0, z0, x0, 0, z1, x1, 0, z1, x0, 0, z0, x1, 0, z1, x1, 0, z0);
	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new BufferAttribute(new Float32Array(at), 3));
	geometry.computeVertexNormals();
	return geometry;
}

/** A unit pane whose off-centre opening covers `(hx1 - hx0) * (hz1 - hz0)`, tiled edge to edge. */
export function holedPane(hx0: number, hx1: number, hz0: number, hz1: number) {
	const xs = [-0.5, hx0, hx1, 0.5];
	const zs = [-0.5, hz0, hz1, 0.5];
	const rects: [number, number, number, number][] = [];
	for (let i = 0; i < 3; i++)
		for (let j = 0; j < 3; j++)
			if (i !== 1 || j !== 1) rects.push([xs[i]!, xs[i + 1]!, zs[j]!, zs[j + 1]!]);
	return rectangles(rects);
}
