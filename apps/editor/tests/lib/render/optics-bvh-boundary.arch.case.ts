/**
 * BV1 — `optics-bvh-boundary`: one module imports the optical BVH dependency.
 *
 * `bvh-migration.md` confines `biskiq-optics-bvh` (the pinned `three-mesh-bvh`
 * 0.10.1 alias) to `lib/render/bvh-adapter.ts`, so its classes never cross
 * worker, Canvas or domain boundaries and its WebGPU subpath stays lazy. Extras
 * keeps its own `three-mesh-bvh` line; editor source never imports that bare
 * package either.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EDITOR_SRC, listSourceFiles, parseModuleSpecifiers } from '../../helpers/import-closure';

const ADAPTER = 'lib/render/bvh-adapter.ts';
const SOURCE = /\.(ts|js|mjs|svelte)$/;
const BVH_PACKAGE = /^(biskiq-optics-bvh|three-mesh-bvh)(\/|$)/;

describe('optics BVH import boundary', () => {
	it('imports biskiq-optics-bvh and three-mesh-bvh only from the adapter', () => {
		const sites = new Set<string>();
		for (const file of listSourceFiles(EDITOR_SRC)) {
			if (!SOURCE.test(file)) continue;
			const relative = path.relative(EDITOR_SRC, file).split(path.sep).join('/');
			for (const specifier of parseModuleSpecifiers(readFileSync(file, 'utf8'))) {
				if (BVH_PACKAGE.test(specifier)) sites.add(`${relative} → ${specifier}`);
			}
		}
		expect([...sites].sort()).toEqual([
			`${ADAPTER} → biskiq-optics-bvh`,
			`${ADAPTER} → biskiq-optics-bvh/webgpu`,
		]);
	});
});
