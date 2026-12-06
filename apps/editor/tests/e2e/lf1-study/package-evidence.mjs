#!/usr/bin/env node
/**
 * Package the witness output into the reviewable evidence set.
 *
 *   node tests/e2e/lf1-study/package-evidence.mjs <witness-output-dir> [destination] [seeds.json]
 *
 * Converts frames to JPEG, composes the labelled review sheets (As-built Views,
 * sealed/open window, practical off/on, edit journey, orbit), shrinks the orbit
 * recording with the ffmpeg that ships with Playwright and copies the JSON results.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

const source = process.argv[2];
const dest = process.argv[3] ?? 'apps/editor/tests/e2e/lf1-study/evidence';
const seedsPath = process.argv[4];
if (!source) throw new Error('usage: package-evidence.mjs <witness-output-dir> [destination]');
// Start clean so no frame from an earlier run lingers in the reviewed set.
for (const sub of ['frames', 'sheets', 'video']) rmSync(join(dest, sub), { recursive: true, force: true });
mkdirSync(join(dest, 'frames'), { recursive: true });
mkdirSync(join(dest, 'sheets'), { recursive: true });
mkdirSync(join(dest, 'video'), { recursive: true });

const frame = (backend, name) => join(source, 'png', `${backend}-${name}.png`);
const TILE_W = 700;
const TILE_H = 360;
const LABEL_H = 26;

async function sheet(file, rows) {
	// rows: [[{ image, label }]], each row is one line of tiles.
	const cols = Math.max(...rows.map((row) => row.length));
	const composites = [];
	for (let r = 0; r < rows.length; r += 1) {
		for (let c = 0; c < rows[r].length; c += 1) {
			const { image, label } = rows[r][c];
			const input = await sharp(image).resize(TILE_W, TILE_H, { fit: 'cover' }).toBuffer();
			composites.push({ input, left: c * TILE_W, top: r * (TILE_H + LABEL_H) + LABEL_H });
			const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE_W}" height="${LABEL_H}"><rect width="100%" height="100%" fill="#14201c"/><text x="10" y="18" font-family="Helvetica, Arial, sans-serif" font-size="14" fill="#f3efe4">${label.replace(/&/g, '&amp;')}</text></svg>`;
			composites.push({ input: Buffer.from(svg), left: c * TILE_W, top: r * (TILE_H + LABEL_H) });
		}
	}
	await sharp({ create: { width: cols * TILE_W, height: rows.length * (TILE_H + LABEL_H), channels: 3, background: '#14201c' } })
		.composite(composites)
		.jpeg({ quality: 82 })
		.toFile(join(dest, 'sheets', file));
}

async function cropSheet(file, tiles, region) {
	const composites = [];
	for (let c = 0; c < tiles.length; c += 1) {
		const input = await sharp(tiles[c].image).extract(region).resize(TILE_W, Math.round((TILE_W * region.height) / region.width)).toBuffer();
		composites.push({ input, left: c * TILE_W, top: LABEL_H });
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE_W}" height="${LABEL_H}"><rect width="100%" height="100%" fill="#14201c"/><text x="10" y="18" font-family="Helvetica, Arial, sans-serif" font-size="14" fill="#f3efe4">${tiles[c].label}</text></svg>`;
		composites.push({ input: Buffer.from(svg), left: c * TILE_W, top: 0 });
	}
	const height = LABEL_H + Math.round((TILE_W * region.height) / region.width);
	await sharp({ create: { width: tiles.length * TILE_W, height, channels: 3, background: '#14201c' } }).composite(composites).jpeg({ quality: 85 }).toFile(join(dest, 'sheets', file));
}

const VIEW_NAMES = ['1 · Doorway', '2 · Brass and parquet', '3 · Artwork and lamp'];
const backends = readdirSync(source).filter((f) => /^results-.*\.json$/.test(f)).map((f) => f.slice(8, -5));

for (const backend of backends) {
	copyFileSync(join(source, `results-${backend}.json`), join(dest, `results-${backend}.json`));
	for (const file of readdirSync(join(source, 'png')).filter((f) => f.startsWith(`${backend}-`))) {
		await sharp(join(source, 'png', file)).jpeg({ quality: 80 }).toFile(join(dest, 'frames', file.replace(/\.png$/, '.jpg')));
	}
	const views = (name, suffix = '') => [1, 2, 3].map((n) => ({ image: frame(backend, `${name}-view${n}`), label: `${backend} · ${name}${suffix} · ${VIEW_NAMES[n - 1]}` }));
	await sheet(`${backend}-as-built-views.jpg`, [views('asbuilt')]);
	await sheet(`${backend}-window-open-vs-sealed.jpg`, [views('asbuilt', ' (Window open)'), views('diag-sealed', ' (Shutter closed)')]);
	await sheet(`${backend}-practical-zero-vs-authored.jpg`, [views('asbuilt', ' (authored 0.5×)'), views('diag-zero', ' (intensity 0)')]);
	await sheet(`${backend}-stage-dimming-floor.jpg`, [views('asbuilt', ' (authored 0.5×)'), views('stage-dim', ' (Stage floor ⅛×)')]);
	await sheet(`${backend}-sealed-exact-vs-plan-drag.jpg`, [views('diag-sealed', ' (exact source)'), views('diag-dragsealed', ' (Plan drag, saved copy)')]);
	// The sun receiver: the floor under the Window in the Doorway View, open and sealed, enlarged.
	await cropSheet(`${backend}-sun-receiver-crop.jpg`, [
		{ image: frame(backend, 'asbuilt-view1'), label: `${backend} · Doorway · Window open` },
		{ image: frame(backend, 'diag-sealed-view1'), label: `${backend} · Doorway · Shutter closed` },
	], { left: 560, top: 440, width: 560, height: 280 });
	await sheet(`${backend}-edit-journey.jpg`, [
		[
			{ image: frame(backend, 'asbuilt-stage'), label: `${backend} · as-built Stage` },
			{ image: frame(backend, 'journey-prop-moved'), label: 'prop relocated (accepted drag)' },
		],
		[
			{ image: frame(backend, 'journey-opening-moved'), label: 'Opening moved +0.5 m along its wall' },
			{ image: frame(backend, 'journey-finish'), label: 'cabinet carcase Finish: Gloss' },
		],
		[
			{ image: frame(backend, 'journey-cancelled-drag'), label: 'cancelled drag: nothing entered history' },
			{ image: frame(backend, 'cold-stage'), label: 'cold Load of the saved edit' },
		],
	]);
	await sheet(`${backend}-edit-live-vs-cold-load.jpg`, [views('edited-live'), views('cold')]);
	const webm = join(source, 'video', `${backend}-orbit-full.webm`);
	const window = JSON.parse(readFileSync(join(source, `results-${backend}.json`), 'utf8')).orbitVideo;
	if (existsSync(webm)) {
		const ffmpegDir = join(homedir(), 'Library/Caches/ms-playwright');
		const ffmpegRoot = readdirSync(ffmpegDir).find((d) => d.startsWith('ffmpeg-'));
		const binary = ffmpegRoot ? join(ffmpegDir, ffmpegRoot, 'ffmpeg-mac') : null;
		const target = join(dest, 'video', `${backend}-orbit.webm`);
		if (binary && existsSync(binary)) {
			const run = spawnSync(binary, ['-y', ...(window ? ['-ss', String(Math.max(0, window.startSeconds - 0.5)), '-t', String(window.durationSeconds + 1.5)] : []), '-i', webm, '-vf', 'scale=960:-2', '-c:v', 'libvpx', '-b:v', '700k', '-an', target], { encoding: 'utf8' });
			if (run.status !== 0) copyFileSync(webm, target);
		} else copyFileSync(webm, target);
		if (binary && existsSync(binary)) {
			const trimmed = join(dest, 'video', `${backend}-orbit.webm`);
			const extract = spawnSync(binary, ['-y', '-i', trimmed, '-r', '1', '-vf', 'scale=1400:-2', join(dest, 'frames', `${backend}-orbit-%02d.png`)], { encoding: 'utf8' });
			const picked = [1, 3, 5, 7].map((n) => join(dest, 'frames', `${backend}-orbit-${String(n).padStart(2, '0')}.png`)).filter((f) => existsSync(f));
			if (extract.status === 0 && picked.length === 4) {
				await sheet(`${backend}-orbit-frames.jpg`, [[0, 1].map((i) => ({ image: picked[i], label: `${backend} · orbit frame ${[1, 3, 5, 7][i]}s` })), [2, 3].map((i) => ({ image: picked[i], label: `${backend} · orbit frame ${[1, 3, 5, 7][i]}s` }))]);
			}
			for (const file of readdirSync(join(dest, 'frames')).filter((f) => f.startsWith(`${backend}-orbit-`) && f.endsWith('.png'))) {
				await sharp(join(dest, 'frames', file)).jpeg({ quality: 80 }).toFile(join(dest, 'frames', file.replace(/\.png$/, '.jpg')));
				unlinkSync(join(dest, 'frames', file));
			}
		}
	}
}
if (seedsPath) {
	// The reproducible identity of exactly what the witness opened; credentials stay out.
	const identity = JSON.parse(readFileSync(seedsPath, 'utf8')).map(({ backend, projectId, artworkAssetId, identity: recipe, sourceContentId, optics, variants }) => ({
		backend,
		projectId,
		artworkAssetId,
		sourceContentId,
		...recipe,
		optics,
		variants: Object.fromEntries(Object.entries(variants).map(([name, v]) => [name, { variant: v.variant, projectId: v.projectId, artworkAssetId: v.artworkAssetId, sourceContentId: v.sourceContentId, portableSceneSha256: v.identity.portableSceneSha256 }])),
	}));
	writeFileSync(join(dest, 'identity.json'), `${JSON.stringify(identity, null, 2)}\n`);
}
console.log(`Packaged ${backends.join(', ')} into ${dest}`);
