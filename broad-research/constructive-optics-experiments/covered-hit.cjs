/* Planning probe. Run after the existing root npm install, from any directory. */
const { BufferGeometry, Float32BufferAttribute, Ray, Vector3, DoubleSide } = require('three');
const { MeshBVH } = require('three-mesh-bvh');
const assert = require('node:assert/strict');

const geometry = new BufferGeometry();
geometry.setAttribute('position', new Float32BufferAttribute([
  -1, -1, 1, 1, -1, 1, 0, 1, 1,
  -1, -1, 2, 1, -1, 2, 0, 1, 2,
], 3));
geometry.setIndex([0, 1, 2, 3, 4, 5]);
const before = Array.from(geometry.index.array);
const bvh = new MeshBVH(geometry, { indirect: true });
const ray = new Ray(new Vector3(0, 0, 0), new Vector3(0, 0, 1));
// Instance scale (1,1,2). One metre along the world ray is half a local metre.
const localPerWorldMetre = 0.5;
function query(farWorld) {
  const hits = bvh.raycast(ray, DoubleSide, 0, farWorld * localPerWorldMetre);
  hits.sort((a, b) => a.distance - b.distance);
  // First triangle's test texel has zero alpha. Second triangle is opaque.
  const hit = hits.find(candidate => candidate.faceIndex === 1);
  return hit ? hit.distance / localPerWorldMetre : null;
}
assert.equal(bvh.raycastFirst(ray, DoubleSide).faceIndex, 0);
assert.deepEqual(Array.from(geometry.index.array), before);
assert.equal(query(3), null);
assert.equal(query(5), 4);
console.log('nearest geometric face 0; covered world hit at 4 m; 3 m segment clear; index preserved');
