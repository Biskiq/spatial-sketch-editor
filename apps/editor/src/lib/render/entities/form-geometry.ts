/**
 * The native-form render derivative: one canonical `FormMesh` to one
 * `THREE.BufferGeometry`.
 *
 * The kernel deliberately emits no normals and no UVs, so this adapter is the
 * only place both are derived:
 *
 * - **Normals** are `computeVertexNormals` over the kernel's indexed topology.
 *  Cap vertices are separate from side vertices and side vertices are
 *  duplicated at straight anchors, so caps stay flat and curves stay smooth
 *  with no extra split here.
 * - **UVs are metres.** Caps use local `(x, z)` for a plan form and `(x, y)` for
 *  an elevation form; every side vertex uses its own loop's arclength and the
 *  extrusion axis. With metre UVs, `SceneInstanceMaterial` tiling at real scale
 *  is just `repeat = 1 / tileSize`, which is what `surfaceSize = [1, 1]`
 *  produces.
 *
 * Each loop owns its arclength: the outer ring keeps the landed mapping (its
 * closing point is zero, so the last quad mirrors), while a hole ring duplicates
 * its closing seam at the loop perimeter. The kernel publishes `vertexLoop` and
 * `vertexArclength`; this adapter reads them instead of re-deriving ownership
 * from positions.
 *
 * The geometry owns copies of every mutable buffer it hands to the GPU; the
 * cached `FormMesh` is shared and must stay immutable. Dispose the geometry
 * when the source changes or the entity unmounts.
 */
import { BufferAttribute, BufferGeometry, Float32BufferAttribute } from 'three';
import type { FormMesh } from '@portfolio/geometry-core';

/**
 * The two profile planes the kernel extrudes in.
 *
 * Declared locally rather than imported from the Scene types: this adapter is
 * reachable from the geometry store, and a type-only edge to `$lib/content/scene`
 * would put project-model in a representation's import closure. The union is the
 * same one `SceneFormPlane` names, so a caller passes it unchanged.
 */
type SceneFormPlane = 'plan' | 'elevation';

export function buildFormGeometry(mesh: FormMesh, plane: SceneFormPlane): BufferGeometry {
	const source = mesh.positions;
	const vertexCount = source.length / 3;
	const profilePoints = mesh.profilePointCount;
	const capVertexCount = mesh.capVertexCount;
	// The kernel emits the base-cap ring, then the top-cap ring, then the side
	// ring(s); a form is only renderable when that layout is present.
	if (profilePoints < 3 || vertexCount < capVertexCount) {
		throw new Error('A form mesh needs a base and a top cap before it can be rendered.');
	}

	const positions = new Float32Array(source.length);
	for (let index = 0; index < source.length; index += 1) positions[index] = source[index]!;

	const uvs = new Float32Array(vertexCount * 2);
	for (let vertex = 0; vertex < vertexCount; vertex += 1) {
		const x = source[vertex * 3]!;
		const y = source[vertex * 3 + 1]!;
		const z = source[vertex * 3 + 2]!;
		let u = x;
		let v = plane === 'plan' ? z : y;
		if (vertex >= capVertexCount && mesh.vertexLoop[vertex]! >= 0) {
			u = mesh.vertexArclength[vertex]!;
			v = plane === 'plan' ? y : z;
		}
		uvs[vertex * 2] = u;
		uvs[vertex * 2 + 1] = v;
	}

	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
	geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
	geometry.setIndex(new BufferAttribute(new Uint32Array(mesh.indices), 1));
	geometry.computeVertexNormals();
	geometry.computeBoundingBox();
	geometry.computeBoundingSphere();
	geometry.userData.formRegions = mesh.regions;
	return geometry;
}
