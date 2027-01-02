import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { DataTexture } from 'three';
import {
	loadFinishTexture,
	textureSourceMemoryStats,
	releaseTextureScope,
} from '$lib/render/resources/texture-store';
import {
	clearFormEvaluationCache,
	evaluateFormMesh,
	FORM_EVALUATION_CACHE_LIMIT,
} from '$lib/content/form-evaluation';
import { spine } from './workload';
import { digest, report } from './meta';

const sets = [
	'wood-oak-veneer',
	'textile-linen',
	'masonry-brick-red',
	'stone-travertine',
	'tile-ceramic-white',
];
const files: Array<{ uri: string; width: number; height: number; bytes: number; sha256: string }> = [];
const scope = {
	scopeId: 'h1',
	async loader(uri: string) {
		const file = await readFile('apps/editor/static' + uri);
		const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
		const { width, height } = info;
		assert.equal(data.length, width * height * 4);
		files.push({
			uri,
			width,
			height,
			bytes: file.length,
			sha256: digest(new Uint8Array(file.buffer, file.byteOffset, file.byteLength)),
		});
		const texture = new DataTexture(
			new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
			width,
			height,
		);
		texture.userData.s8SourceBytes = file.length;
		return texture;
	},
};
const read = (id: string) =>
	Promise.all([
		loadFinishTexture('/textures/' + id + '/color.webp', 'color', scope),
		loadFinishTexture('/textures/' + id + '/normal.webp', 'normal', scope),
		loadFinishTexture('/textures/' + id + '/orm.webp', 'roughness', scope),
		loadFinishTexture('/textures/' + id + '/orm.webp', 'occlusion', scope),
	]);
const samples = [];
for (const n of [1, 5, 576]) {
	const leases = await Promise.all(Array.from({ length: n }, (_, i) => read(sets[i % 5])));
	assert(
		leases.every(
			([c, normal, r, o], i) =>
				c === leases[i % 5][0] && normal === leases[i % 5][1] && r === o && r === leases[i % 5][2],
		),
	);
	assert.equal(files.length, 3 * Math.min(n, 5));
	samples.push({ n, ...textureSourceMemoryStats() });
}
// Same URI, different policy. Read only, never bind ORM as an actual colour.
await loadFinishTexture('/textures/' + sets[0] + '/orm.webp', 'color', scope);
const split = textureSourceMemoryStats();
assert.equal(split.liveSources, 16);
releaseTextureScope(scope.scopeId);
const released = textureSourceMemoryStats();
assert.equal(released.liveSources, 0);
assert.equal(released.decodedBytes, 0);

function scan(n: number, ordered: boolean) {
	const heights = Array.from({ length: 576 }, (_, i) => i % n);
	if (ordered) heights.sort((a, b) => a - b);
	const inputs = heights.map((i) => spine((2500 + i) / 10000));
	clearFormEvaluationCache();
	const seen = new Set();
	const passes = [];
	for (let j = 0; j < 6; j++) {
		const count = seen.size;
		const t = performance.now();
		for (const source of inputs) {
			const mesh = evaluateFormMesh(source);
			assert(mesh);
			seen.add(mesh);
		}
		passes.push({ ms: performance.now() - t, newMeshes: seen.size - count });
	}
	return { n, ordered, passes };
}
const scans = [1, 256, 257, 576].flatMap((n) => [scan(n, false), scan(n, true)]);
assert.equal(FORM_EVALUATION_CACHE_LIMIT, 256);
report('/tmp/house-sharing.json', { files, samples, split, released, scans });
console.log(
	samples,
	scans.map((s) => [s.n, s.ordered, s.passes[3]]),
);
