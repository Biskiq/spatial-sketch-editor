import { Box3, Ray, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { opticalObjectIndex } from '$lib/render/bvh-adapter';
import { boxEntry } from '$lib/render/optics/bounds';
import { buildOccurrenceTree } from '$lib/render/optics/tlas';

const entries = Array.from({ length: 192 }, (_, index) => {
	const x = index % 48 * 0.27;
	const z = -(Math.floor(index / 48) + 1) * 4;
	return { path: String(index), bounds: new Box3(new Vector3(x, 0, z - 0.01), new Vector3(x + 0.08, 2.2, z)) };
});
const rays = Array.from({ length: 512 }, (_, index) => new Ray(
	new Vector3((index % 131) * 0.1, 0.025 + ((index * 7) % 12) * 0.21, 0),
	new Vector3(((index * 23) % 37 - 18) * 0.013, 0, -1).normalize(),
));
const changed = [{ path: '25', bounds: entries[25]!.bounds.clone().translate(new Vector3(0.13, 0, 0)) }];
const added = { path: 'added', bounds: new Box3(new Vector3(5, 0, -17), new Vector3(5.3, 3, -16)) };

function compare(kind: 'local' | 'object') {
	const start = performance.now();
	const index = kind === 'local' ? buildOccurrenceTree(entries) : opticalObjectIndex(entries);
	const buildMs = performance.now() - start;
	const beginRefit = performance.now();
	const nodes = index.refit(changed);
	const refitMs = performance.now() - beginRefit;
	const replacement = entries.map((entry) => entry.path === '25' ? changed[0]! : entry);
	const lookup = new Map(replacement.map(({ path, bounds }) => [path, bounds]));
	const expected = rays.map((ray) => replacement.filter(({ bounds }) => boxEntry(bounds, ray, 0, 20) < Infinity).map(({ path }) => path).sort());
	let boxTests = 0;
	let candidates = 0;
	const beginCast = performance.now();
	const casts = rays.map((ray) => {
		const hits: string[] = [];
		const visit = (path: string) => {
			candidates++;
			if (boxEntry(lookup.get(path)!, ray, 0, 20) < Infinity) hits.push(path);
			return false;
		};
		if ('cost' in index) boxTests += index.cast(ray, 0, () => 20, visit);
		else index.cast((box) => {
			boxTests++;
			return boxEntry(box, ray, 0, 20) < Infinity;
		}, visit);
		return hits.sort();
	});
	const castMs = performance.now() - beginCast;
	expect(casts).toEqual(expected);
	const beforeTopology = performance.now();
	const rebuilt = kind === 'local' ? buildOccurrenceTree([...replacement, added]) : opticalObjectIndex([...replacement, added]);
	const topologyMs = performance.now() - beforeTopology;
	expect(rebuilt.nodes).toBeGreaterThan(index.nodes);
	return { buildMs, refitMs, castMs, topologyMs, nodes, totalNodes: index.nodes, boxTests, candidates,
		reportedBytes: 'bytes' in index ? index.bytes : index.numericBytes };
}

it('compares occurrence traversal and rigid-motion locality against upstream ObjectBVH', () => {
	const pairs = Array.from({ length: 8 }, (_, round) => {
		if (round % 2) {
			const object = compare('object');
			return { object, local: compare('local') };
		}
		const local = compare('local');
		return { local, object: compare('object') };
	});
	expect(pairs.every(({ local, object }) => local.nodes < object.nodes && object.nodes === object.totalNodes)).toBe(true);
	expect(pairs.every(({ local }) => local.candidates > 0 && local.boxTests > 0)).toBe(true);
	if (process.env.V1_TLAS_EVIDENCE === '1') console.log(JSON.stringify(pairs));
});
