/**
 * Build the ML10 live-witness stair fixture.
 *
 * The GLB is intentionally ordinary creator-import material: one mesh per
 * measured tread, no native Layout stair type and no new import format. Run:
 *
 *   node tools/fixtures/generate-stair-glb.mjs
 */
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';

const STEPS = 12;
const RISE = 0.18;
const RUN = 0.28;
const WIDTH = 1.1;
const output = resolve(
	fileURLToPath(new URL('../../apps/editor/tests/fixtures/staircase.glb', import.meta.url)),
);

const vertices = [];
const normals = [];
const indices = [];

function box(x0, y0, z0, x1, y1, z1) {
	const faces = [
		[
			[x0, y1, z0],
			[x1, y1, z0],
			[x1, y1, z1],
			[x0, y1, z1],
			[0, 1, 0],
		],
		[
			[x0, y0, z0],
			[x0, y1, z0],
			[x1, y1, z0],
			[x1, y0, z0],
			[0, 0, -1],
		],
		[
			[x1, y0, z0],
			[x1, y1, z0],
			[x1, y1, z1],
			[x1, y0, z1],
			[1, 0, 0],
		],
		[
			[x1, y0, z1],
			[x1, y1, z1],
			[x0, y1, z1],
			[x0, y0, z1],
			[0, 0, 1],
		],
		[
			[x0, y0, z1],
			[x0, y1, z1],
			[x0, y1, z0],
			[x0, y0, z0],
			[-1, 0, 0],
		],
		[
			[x0, y0, z0],
			[x1, y0, z0],
			[x1, y0, z1],
			[x0, y0, z1],
			[0, -1, 0],
		],
	];
	for (const [a, b, c, d, normal] of faces) {
		const base = vertices.length / 3;
		for (const point of [a, b, c, d]) {
			vertices.push(...point);
			normals.push(...normal);
		}
		indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
	}
}

// One solid box per tread: step i has its walking surface at (i + 1) * RISE
// and runs from i * RUN to (i + 1) * RUN. The model's floor pivot is y = 0.
for (let step = 0; step < STEPS; step += 1) {
	box(-WIDTH / 2, 0, step * RUN, WIDTH / 2, (step + 1) * RISE, (step + 1) * RUN);
}

const document = new Document();
const buffer = document.createBuffer('stair-buffer');
const position = document
	.createAccessor('stair-positions')
	.setType('VEC3')
	.setArray(new Float32Array(vertices))
	.setBuffer(buffer);
const normal = document
	.createAccessor('stair-normals')
	.setType('VEC3')
	.setArray(new Float32Array(normals))
	.setBuffer(buffer);
const index = document
	.createAccessor('stair-indices')
	.setType('SCALAR')
	.setArray(new Uint32Array(indices))
	.setBuffer(buffer);
const material = document
	.createMaterial('Stair concrete')
	.setBaseColorFactor([0.56, 0.55, 0.52, 1])
	.setRoughnessFactor(0.82)
	.setMetallicFactor(0);
const primitive = document
	.createPrimitive()
	.setAttribute('POSITION', position)
	.setAttribute('NORMAL', normal)
	.setIndices(index)
	.setMaterial(material);
const mesh = document.createMesh('Staircase').addPrimitive(primitive);
const node = document
	.createNode('Staircase 1.10 x 2.16 x 3.36 m')
	.setMesh(mesh)
	.setExtras({
		kind: 'test-fixture',
		widthMeters: WIDTH,
		riserMeters: RISE,
		runMeters: RUN,
		treads: STEPS,
		totalRiseMeters: STEPS * RISE,
		totalRunMeters: STEPS * RUN,
	});
document.createScene('Staircase').addChild(node);

await mkdir(dirname(output), { recursive: true });
await new NodeIO().write(output, document);
console.log(`Wrote ${output}`);
