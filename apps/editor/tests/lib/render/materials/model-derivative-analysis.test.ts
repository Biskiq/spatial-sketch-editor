/**
 * T2.S8 D follow-up — the headless approved-derivative analyzer.
 *
 * The production route feeds the bytes it observed from the approved model
 * lease into this module. Parsing the committed two-UV GLB here proves the
 * analyzer reads both native UV sets and reports one draw, rather than the
 * production tests only exercising a hand-built analysis object.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { analyzeModelDerivativeBytes } from '$lib/render/materials/model-derivative-analysis';
import { ingestCreatorImport } from '$lib/authoring/adapters/scene/import/ingest';
import { summarizeDrawGeometry } from '@portfolio/project-model/materials';

function oracleBytes(): Uint8Array {
	return new Uint8Array(
		readFileSync(fileURLToPath(new URL('./__fixtures__/s8/two-uv-glb.glb', import.meta.url)))
	);
}

describe('approved model derivative analysis', () => {
	it('parses the exact GLB bytes and reports its native UV0 and UV1 sets', async () => {
		const bytes = new Uint8Array(
			readFileSync(
				fileURLToPath(new URL('./__fixtures__/s8/two-uv-glb.glb', import.meta.url))
			)
		);
		const digest = `sha256-${'a'.repeat(64)}`;
		const analysis = await analyzeModelDerivativeBytes(bytes, digest);
		expect(analysis.digest).toBe(digest);
		expect(analysis.draws).toHaveLength(1);
		expect(analysis.draws[0]!.geometry.positions.length).toBeGreaterThan(0);
		expect(analysis.draws[0]!.geometry.uvs[0]).not.toBeNull();
		expect(analysis.draws[0]!.geometry.uvs[1]).not.toBeNull();
	});

	it('qualifies both UV sets on the approved meshopt derivative, not only the source', async () => {
		// The creator-import recipe quantizes: POSITION becomes a strided int16
		// accessor and TEXCOORD a normalized integer. Reading the backing arrays
		// raw made every derivative look malformed, so the Material editor refused
		// UV0 and UV1 on the very model this fixture qualifies.
		const outcome = await ingestCreatorImport({
			files: [{ path: 'two-uv.glb', bytes: oracleBytes() }],
			parameters: { metresPerSourceUnit: 1, pivot: 'bottom-centre' }
		});
		if (outcome.kind !== 'prepared') throw new Error(`${outcome.code}: ${outcome.message}`);
		const analysis = await analyzeModelDerivativeBytes(outcome.derivative.bytes, 'sha256-derivative');
		expect(analysis.draws).toHaveLength(1);
		const geometry = analysis.draws[0]!.geometry;
		expect(geometry.positions.length).toBe(4 * 3);
		for (const uv of geometry.uvs) {
			expect(uv).not.toBeNull();
			for (const value of Array.from(uv!)) {
				expect(value).toBeGreaterThanOrEqual(0);
				expect(value).toBeLessThanOrEqual(1);
			}
		}
		const draw = summarizeDrawGeometry(analysis.draws[0]!.drawKey, geometry);
		expect(draw.invalidGeometry).toBeUndefined();
		expect(draw.uvSets).toEqual([0, 1]);
		expect(draw.normalFrameSets).toEqual([0, 1]);
	});
});
