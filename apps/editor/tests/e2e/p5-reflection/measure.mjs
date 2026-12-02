import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ciede2000, patchLabs } from '../../../../../prototypes/appearance-ux/shared/measure.js';
import { decodePng } from '../d8c-probe/requal/png.mjs';

const directory = process.argv[2];
if (!directory) throw new Error('Provide the directory produced by run.mjs');
const load = (backend, name) => decodePng(readFileSync(join(directory, `${backend}-${name}.png`)));
const report = (backend) => JSON.parse(readFileSync(join(directory, `${backend}.json`), 'utf8'));
const linear = (byte) => {
	const c = byte / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

function patch(image, [x, y]) {
	const data = new Uint8Array(81 * 4);
	let offset = 0;
	let luminance = 0;
	let clipped = 0;
	for (let row = y - 4; row <= y + 4; row++) {
		for (let column = x - 4; column <= x + 4; column++) {
			const start = (row * image.width + column) * 4;
			const pixel = image.data.subarray(start, start + 4);
			data.set(pixel, offset);
			offset += 4;
			const [r, g, b] = pixel;
			luminance += 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
			if (r >= 254 || g >= 254 || b >= 254) clipped++;
		}
	}
	return { lab: patchLabs(data, 9, [0, 1], 1)[0], luminance: luminance / 81, clipped };
}

const presets = ['daylight', 'overcast', 'dusk', 'studio'];
const categories = ['interior', 'exterior'];
const number = (value) => Number(value.toFixed(5));
const matrix = {};
const violations = [];
for (const backend of ['webgpu', 'webgl2']) {
	const run = report(backend);
	const { patches } = run;
	if (run.orbitBuilds !== 0 || run.teardown.ready !== 0 || run.teardown.running !== 0 ||
		run.beforeTeardown.peakReady > 2 || run.beforeTeardown.failures ||
		run.beforeTeardown.staleResults) violations.push(`${backend}: lifetime`);
	matrix[backend] = {
		lifetime: { orbitBuilds: run.orbitBuilds, beforeTeardown: run.beforeTeardown, teardown: run.teardown },
		presets: {},
	};
	for (const preset of presets) {
		const base = load(backend, `${preset}-baseline`);
		const local = load(backend, `${preset}-local`);
		const snapshot = load(backend, `${preset}-local-snapshot`);
		const snapshotBaseline = load(backend, `${preset}-baseline-snapshot`);
		const fallback = load('webgl2', `${preset}-local`);
		let matteAndArtwork = 0;
		let newClipped = 0;
		let backendDeltaE = 0;
		let snapshotDeltaE = 0;
		let snapshotEncodingDeltaE = 0;
		for (const [key, position] of Object.entries(patches)) {
			const after = patch(local, position);
			backendDeltaE = Math.max(backendDeltaE, ciede2000(after.lab, patch(fallback, position).lab));
			// Snapshot has a smaller target and linear byte quantization. Compare interiors
			// of flat fidelity patches at matched normalized positions.
			if (key.endsWith('/wall') || key.includes('/artwork/')) {
				const before = patch(base, position);
				matteAndArtwork = Math.max(matteAndArtwork, ciede2000(before.lab, after.lab));
				if (key.includes('/artwork/')) newClipped += Math.max(0, after.clipped - before.clipped);
				const matchedPosition = [Math.round(position[0] * 2 / 3), Math.round(position[1] * 2 / 3)];
				const snap = patch(snapshot, matchedPosition);
				snapshotDeltaE = Math.max(snapshotDeltaE, ciede2000(snap.lab, patch(snapshotBaseline, matchedPosition).lab));
				snapshotEncodingDeltaE = Math.max(snapshotEncodingDeltaE, ciede2000(after.lab, snap.lab));
			}
		}
		const contrast = {};
		let inspectionDeltaE = 0;
		for (const category of categories) {
			contrast[category] = {};
			for (const material of ['steel', 'brass']) {
				const key = `${category}/${material}-rough`;
				const names = category === 'interior' ? ['light', 'dark'] : ['upper', 'west'];
				const luminance = names.map((role) => patch(local, patches[`${key}/${role}`]).luminance);
				const separation = Math.abs(luminance[0] - luminance[1]);
				contrast[category][material] = number(separation);
				if (preset !== 'studio' && separation < 0.03) {
					violations.push(`${backend}/${preset}/${key}: contrast ${separation}`);
				}
			}
			const a = load(backend, `e7-${preset}-${category}-stage`);
			const b = load(backend, `e7-${preset}-${category}-inspection`);
			const labs = patchLabs(b.data, 192);
			for (const [i, lab] of patchLabs(a.data, 192).entries()) {
				inspectionDeltaE = Math.max(inspectionDeltaE, ciede2000(lab, labs[i]));
			}
		}
		if (matteAndArtwork > 2 || newClipped || backendDeltaE > 2 ||
			snapshotDeltaE > 2 || inspectionDeltaE > 2) violations.push(`${backend}/${preset}: fidelity`);
		matrix[backend].presets[preset] = {
			matteAndArtworkDeltaE00: number(matteAndArtwork), newClippedArtworkPatchPixels: newClipped,
			backendDeltaE00: number(backendDeltaE), snapshotDeltaE00: number(snapshotDeltaE),
			snapshotEncodingDeltaE00: number(snapshotEncodingDeltaE),
			inspectionDeltaE00: number(inspectionDeltaE), contrast,
		};
	}
}
console.log(JSON.stringify({ matrix, violations }, null, 2));
if (violations.length) process.exitCode = 1;
