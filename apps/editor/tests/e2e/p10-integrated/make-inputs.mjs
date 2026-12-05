import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

const [output] = process.argv.slice(2);
assert(output, 'Expected an output directory');
await mkdir(output, { recursive: true });

const edge = 128;
const specimen = {
	P10_colour: (x, y) => [x < y ? 190 : 70, y % 32 < 5 ? 115 : 64, x % 32 < 4 ? 180 : 95],
	P10_nor_gl: (x, y) => [x < 64 ? 145 : 110, y < 64 ? 144 : 110, 253],
	P10_ARM: (x, y) => [x < 64 ? 220 : 180, y < 64 ? 55 : 190, x < y ? 0 : 128],
	P10_roughness: () => [240, 240, 240],
};

for (const [name, sample] of Object.entries(specimen)) {
	const data = Buffer.alloc(edge * edge * 3);
	for (let y = 0; y < edge; y += 1) {
		for (let x = 0; x < edge; x += 1) {
			data.set(sample(x, y), (y * edge + x) * 3);
		}
	}
	await sharp(data, { raw: { width: edge, height: edge, channels: 3 } })
		.png()
		.toFile(join(output, name + '.png'));
}
