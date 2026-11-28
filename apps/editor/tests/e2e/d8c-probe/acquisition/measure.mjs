#!/usr/bin/env node
/**
 * Measure each source's geometry in glTF space (+Y up, metres): overall and
 * per-material primitive bounds, top/bottom extents and mount/emitter candidates.
 * Evidence only; nothing here writes an asset.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.argv[2];
if (!ROOT) throw new Error(`usage: ${process.argv[1]} <retention>/acquisition`);
const SLUGS = [
  'hanging_industrial_lamp',
  'modern_ceiling_lamp_01',
  'lantern_chandelier_01',
  'industrial_wall_sconce',
];

function accessorFloats(gltf, bin, index) {
  const accessor = gltf.accessors[index];
  const view = gltf.bufferViews[accessor.bufferView];
  const componentBytes = 4;
  const stride = view.byteStride ?? componentBytes * 3;
  const offset = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const out = [];
  for (let i = 0; i < accessor.count; i += 1) {
    const base = offset + i * stride;
    out.push([bin.readFloatLE(base), bin.readFloatLE(base + 4), bin.readFloatLE(base + 8)]);
  }
  return out;
}

function quatMatrix([x, y, z, w]) {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}

function transform(point, node) {
  const t = node.translation ?? [0, 0, 0];
  const r = node.rotation ?? [0, 0, 0, 1];
  const s = node.scale ?? [1, 1, 1];
  const m = quatMatrix(r);
  return [
    m[0][0] * point[0] * s[0] + m[0][1] * point[1] * s[1] + m[0][2] * point[2] * s[2] + t[0],
    m[1][0] * point[0] * s[0] + m[1][1] * point[1] * s[1] + m[1][2] * point[2] * s[2] + t[1],
    m[2][0] * point[0] * s[0] + m[2][1] * point[1] * s[1] + m[2][2] * point[2] * s[2] + t[2],
  ];
}

function boundsOf(points) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of points) {
    for (let i = 0; i < 3; i += 1) {
      min[i] = Math.min(min[i], p[i]);
      max[i] = Math.max(max[i], p[i]);
    }
  }
  return {
    min,
    max,
    size: max.map((value, i) => value - min[i]),
    centre: max.map((value, i) => (value + min[i]) / 2),
  };
}

const report = [];
for (const slug of SLUGS) {
  const base = join(ROOT, slug, '1k');
  const gltf = JSON.parse(readFileSync(join(base, `${slug}_1k.gltf`), 'utf8'));
  const bin = readFileSync(join(base, gltf.buffers[0].uri));
  const node = gltf.nodes[0];
  const primitives = [];
  let all = [];
  for (const mesh of gltf.meshes) {
    for (const primitive of mesh.primitives) {
      const points = accessorFloats(gltf, bin, primitive.attributes.POSITION).map((p) => transform(p, node));
      all = all.concat(points);
      primitives.push({
        material: gltf.materials[primitive.material]?.name ?? null,
        materialIndex: primitive.material,
        bounds: boundsOf(points),
        vertices: points.length,
        triangles: (gltf.accessors[primitive.indices]?.count ?? points.length) / 3,
      });
    }
  }
  const overall = boundsOf(all);
  const top = all.filter((p) => p[1] > overall.max[1] - 0.01);
  const bottom = all.filter((p) => p[1] < overall.min[1] + 0.01);
  const topCentre = [
    top.reduce((sum, p) => sum + p[0], 0) / top.length,
    overall.max[1],
    top.reduce((sum, p) => sum + p[2], 0) / top.length,
  ];
  const bottomCentre = [
    bottom.reduce((sum, p) => sum + p[0], 0) / bottom.length,
    overall.min[1],
    bottom.reduce((sum, p) => sum + p[2], 0) / bottom.length,
  ];
  const backPlate = all.filter((p) => p[2] < overall.min[2] + 0.002);
  const backPlateCentre = [
    backPlate.reduce((sum, p) => sum + p[0], 0) / backPlate.length,
    backPlate.reduce((sum, p) => sum + p[1], 0) / backPlate.length,
    overall.min[2],
  ];
  report.push({
    slug,
    node,
    overall,
    topCentre,
    bottomCentre,
    backPlateCentre: overall.min[2] > -0.001 ? backPlateCentre : null,
    primitives,
  });
  console.log(`\n=== ${slug} ===`);
  console.log('overall', overall);
  console.log('topCentre', topCentre, 'bottomCentre', bottomCentre);
  for (const p of primitives) {
    console.log(`  ${p.material}: ${p.triangles} tris, size`, p.bounds.size.map((n) => n.toFixed(3)), 'min', p.bounds.min.map((n) => n.toFixed(3)), 'max', p.bounds.max.map((n) => n.toFixed(3)), 'centre', p.bounds.centre.map((n) => n.toFixed(3)));
  }
}
writeFileSync(join(ROOT, 'geometry-report.json'), JSON.stringify(report, null, 2));
