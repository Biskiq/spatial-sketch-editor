#!/usr/bin/env node
/**
 * Retain and explain the worst D8c.2 pixel-difference pair.
 *
 *   node under-view-diff.mjs <stage-q-dir> <stage-p-dir> <out.jpg> <out.json>
 *
 * Reads `production-verification.json` from Stage Q, takes its worst pixel pair
 * (the Lantern under view), and decomposes the difference by region, amplitude,
 * sign and integer-pixel alignment. Writes the statistics and a three-panel
 * comparison: production, qualified reference, and the absolute difference
 * amplified 16×. The 44.6% figure is a count of pixels over 2/255, not a share
 * of visible content; this record shows where and how large those pixels are.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { decodePng } from './png.mjs';
import { classify } from './metrics.mjs';

const [qDir, pDir, outImage, outJson] = process.argv.slice(2);
if (!qDir || !pDir || !outImage || !outJson) {
	throw new Error('usage: under-view-diff.mjs <q-dir> <p-dir> <out.jpg> <out.json>');
}

const verification = JSON.parse(readFileSync(join(qDir, 'production-verification.json'), 'utf8'));
const pair = verification.worst?.pixels?.[0];
if (pair === undefined) throw new Error('production-verification.json has no worst pixel pair');
if (pair.view !== 'under' || !pair.id.startsWith('Q-lantern-production-')) {
	throw new Error(`expected the worst pair to be the Lantern under view, got ${pair.id}`);
}

const qPng = decodePng(
	readFileSync(join(qDir, 'png', `${`${pair.id}@${pair.backend}`.replace('@', '__')}.png`))
);
const pPng = decodePng(
	readFileSync(
		join(pDir, 'png', `${`${pair.reference}@${pair.backend}`.replace('@', '__')}.png`)
	)
);
if (qPng.width !== pPng.width || qPng.height !== pPng.height) {
	throw new Error('production and reference captures have different dimensions');
}

const maskPrefix = `${pair.backend}__`;
const maskSuffix = `__${pair.world}__${pair.view}__`;
const maskDir = join(qDir, 'mask');
const maskFile = readdirSync(maskDir).find(
	(name) => name.startsWith(maskPrefix) && name.includes(maskSuffix) && name.endsWith('__1__production.png')
);
if (maskFile === undefined) throw new Error(`no mask for ${pair.backend} ${pair.world} ${pair.view}`);
const classes = classify(decodePng(readFileSync(join(maskDir, maskFile))));

const width = qPng.width;
const height = qPng.height;
const n = width * height;
const threshold = 2;
const amplification = 16;
const regions = new Map();
const deltaHistogram = new Uint32Array(256);
let differing = 0;
let sumAbs = 0;
let maxDelta = 0;
const diffRaw = Buffer.alloc(width * height * 3);

for (let i = 0; i < n; i += 1) {
	const q = [qPng.data[i * 4], qPng.data[i * 4 + 1], qPng.data[i * 4 + 2]];
	const p = [pPng.data[i * 4], pPng.data[i * 4 + 1], pPng.data[i * 4 + 2]];
	let delta = 0;
	let signed = 0;
	for (let c = 0; c < 3; c += 1) {
		const value = q[c] - p[c];
		if (Math.abs(value) > delta) {
			delta = Math.abs(value);
			signed = Math.sign(value);
		}
	}
	const label = classes.labels[i] >= 0 ? classes.names[classes.labels[i]] : 'antialias';
	const region = regions.get(label) ?? {
		pixels: 0,
		differing: 0,
		sumAbs: 0,
		signedR: 0,
		signedG: 0,
		signedB: 0,
		lumaQ: 0,
		lumaP: 0
	};
	region.pixels += 1;
	region.sumAbs += delta;
	region.signedR += p[0] - q[0];
	region.signedG += p[1] - q[1];
	region.signedB += p[2] - q[2];
	region.lumaQ += 0.2126 * q[0] + 0.7152 * q[1] + 0.0722 * q[2];
	region.lumaP += 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
	if (delta > threshold) {
		differing += 1;
		region.differing += 1;
		deltaHistogram[delta] += 1;
	}
	regions.set(label, region);
	sumAbs += delta;
	maxDelta = Math.max(maxDelta, delta);
	const shown = Math.min(255, delta * amplification);
	diffRaw[i * 3] = shown;
	diffRaw[i * 3 + 1] = shown;
	diffRaw[i * 3 + 2] = shown;
}

const percentile = (q) => {
	let accumulated = 0;
	for (let value = 0; value < 256; value += 1) {
		accumulated += deltaHistogram[value];
		if (accumulated >= q * differing) return value;
	}
	return 255;
};
const band = (low, high) => {
	let count = 0;
	for (let value = low; value <= high; value += 1) count += deltaHistogram[value];
	return { pixels: count, share: differing === 0 ? 0 : count / differing };
};

const regionReport = {};
for (const [label, region] of regions) {
	if (region.pixels === 0) continue;
	regionReport[label] = {
		pixels: region.pixels,
		shareOfFrame: region.pixels / n,
		differing: region.differing,
		shareOfRegionDiffering: region.differing / region.pixels,
		shareOfAllDifferences: differing === 0 ? 0 : region.differing / differing,
		meanAbsoluteDelta: region.sumAbs / region.pixels,
		signedMeanRgb: [
			region.signedR / region.pixels,
			region.signedG / region.pixels,
			region.signedB / region.pixels
		],
		meanLuma: { q: region.lumaQ / region.pixels, reference: region.lumaP / region.pixels }
	};
}

const unshifted = differing / n;
let best = { dx: 0, dy: 0, fraction: unshifted };
for (let dy = -4; dy <= 4; dy += 1) {
	for (let dx = -4; dx <= 4; dx += 1) {
		let changed = 0;
		let compared = 0;
		for (let y = Math.max(0, -dy); y < Math.min(height, height - dy); y += 1) {
			for (let x = Math.max(0, -dx); x < Math.min(width, width - dx); x += 1) {
				const i = y * width + x;
				const j = (y + dy) * width + (x + dx);
				let delta = 0;
				for (let c = 0; c < 3; c += 1) {
					delta = Math.max(delta, Math.abs(qPng.data[i * 4 + c] - pPng.data[j * 4 + c]));
				}
				if (delta > threshold) changed += 1;
				compared += 1;
			}
		}
		const fraction = changed / compared;
		if (fraction < best.fraction) best = { dx, dy, fraction };
	}
}

const statistics = {
	formatVersion: 1,
	pair: {
		id: pair.id,
		reference: pair.reference,
		backend: pair.backend,
		world: pair.world,
		view: pair.view,
		stop: pair.stop,
		pixelFraction: pair.pixelFraction,
		receiverDeltaL: pair.receiverDeltaL,
		fixtureLDelta: pair.fixtureLDelta
	},
	frame: { width, height, pixels: n, threshold },
	difference: {
		pixels: differing,
		fraction: differing / n,
		meanAbsoluteChannelDelta: sumAbs / n,
		maxChannelDelta: maxDelta,
		medianMaxChannelDelta: percentile(0.5),
		percentiles: {
			p50: percentile(0.5),
			p75: percentile(0.75),
			p90: percentile(0.9),
			p95: percentile(0.95),
			p99: percentile(0.99)
		},
		bands: {
			threeToFour: band(3, 4),
			fiveToEight: band(5, 8),
			nineToSixteen: band(9, 16),
			seventeenToThirtyTwo: band(17, 32),
			thirtyThreeToSixtyFour: band(33, 64),
			sixtyFiveAndAbove: band(65, 255)
		}
	},
	byRegion: regionReport,
	alignment: {
		unshiftedFraction: unshifted,
		bestIntegerShift: { dx: best.dx, dy: best.dy, fraction: best.fraction },
		searchRadius: 4
	},
	amplification,
	mask: maskFile
};

writeFileSync(outJson, `${JSON.stringify(statistics, null, 1)}\n`);

const diffPng = await sharp(diffRaw, { raw: { width, height, channels: 3 } }).png().toBuffer();
const productionPng = await sharp(qPng.data, { raw: { width, height, channels: 4 } }).png().toBuffer();
const referencePng = await sharp(pPng.data, { raw: { width, height, channels: 4 } }).png().toBuffer();
const gap = 8;
const header = 42;
const totalWidth = width * 3 + gap * 2;
const label = (x, text) =>
	`<text x="${x}" y="27" font-family="system-ui, sans-serif" font-size="17" fill="#eeeeee">${text}</text>`;
const svg = Buffer.from(
	`<svg width="${totalWidth}" height="${header}" xmlns="http://www.w3.org/2000/svg">` +
		`<rect width="${totalWidth}" height="${header}" fill="#1b1b1b"/>` +
		label(12, 'Production (shipped GLB)') +
		label(width + gap + 12, 'Qualified reference') +
		label(width * 2 + gap * 2 + 12, '|Δ| × 16') +
		'</svg>'
);
await sharp({
	create: { width: totalWidth, height: header + height, channels: 3, background: '#1b1b1b' }
})
	.composite([
		{ input: svg, top: 0, left: 0 },
		{ input: productionPng, top: header, left: 0 },
		{ input: referencePng, top: header, left: width + gap },
		{ input: diffPng, top: header, left: width * 2 + gap * 2 }
	])
	.jpeg({ quality: 82 })
	.toFile(outImage);

console.log(
	JSON.stringify(
		{
			pair: statistics.pair,
			difference: statistics.difference,
			byRegion: regionReport,
			alignment: statistics.alignment,
			image: outImage,
			json: outJson
		},
		null,
		2
	)
);
