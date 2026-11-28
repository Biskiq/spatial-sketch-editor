#!/usr/bin/env node
/**
 * Lantern glass merge for the D8c requalification and the D8c.2 recipe (sharp).
 *
 *   node merge-glass.mjs <work-dir>
 *
 * Reads `lantern_glass_diff.jpg` and `lantern_glass_alpha.jpg` (written by
 * `derive-variants.mjs extract`) and writes the base-colour RGBA textures that
 * `derive-variants.mjs build` embeds:
 *
 * - `lantern_glass_rgba.png`        alpha = glass_alpha bytes (Stage C `alpha`)
 * - `lantern_glass_rgba_inv.png`    alpha = 255 − glass_alpha (sensitivity `alphainv`)
 * - `lantern_glass_rgba_graph.png`  alpha = 1 − T, the source Blender graph's coverage:
 *   T = Invert(fac 0.5417) of glass_alpha decoded sRGB→linear = 0.5417 + (1 − 2·0.5417)·a_lin
 */
import sharp from 'sharp';
import { join } from 'node:path';

const [work] = process.argv.slice(2);
if (!work) throw new Error('usage: merge-glass.mjs <work-dir>');
const FAC = 0.5416666269302368;
const linear = (v) => {
	const c = v / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const GRAPH = Array.from({ length: 256 }, (_, v) => Math.round(255 * (1 - (FAC + linear(v) * (1 - 2 * FAC)))));

const diff = await sharp(join(work, 'lantern_glass_diff.jpg')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const mask = await sharp(join(work, 'lantern_glass_alpha.jpg')).greyscale().raw().toBuffer({ resolveWithObject: true });
const { width, height } = diff.info;
if (mask.info.width !== width || mask.info.height !== height) throw new Error('diffuse and mask sizes differ');

for (const [name, alphaOf] of [
	['lantern_glass_rgba.png', (a) => a],
	['lantern_glass_rgba_inv.png', (a) => 255 - a],
	['lantern_glass_rgba_graph.png', (a) => GRAPH[a]]
]) {
	const rgba = Buffer.alloc(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		rgba[i * 4] = diff.data[i * 3];
		rgba[i * 4 + 1] = diff.data[i * 3 + 1];
		rgba[i * 4 + 2] = diff.data[i * 3 + 2];
		rgba[i * 4 + 3] = alphaOf(mask.data[i * mask.info.channels]);
	}
	await sharp(rgba, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 9 }).toFile(join(work, name));
	console.log(name);
}
