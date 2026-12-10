/**
 * S1 · Study chart reader: the remap trace and chart overlay over the
 * unmodified LF1 Study recipe. Set `S1_WRITE_EVIDENCE=1` to refresh the
 * committed evidence under `./evidence`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { serializeProjectEnvelope } from '@portfolio/project-model/units';
import { buildStudyProject } from '../lf1-study/study-recipe';
import { readStudySteleEdit, readStudyWindowMove } from './chart-reader';

const ARTWORK = '11111111-1111-4111-8111-111111111111';
const EVIDENCE = join(dirname(fileURLToPath(import.meta.url)), 'evidence');

describe('S1 · Study chart reader', () => {
	it('moves the Study Window by +0.5 m with zero false matches', { timeout: 60_000 }, async () => {
		const reading = await readStudyWindowMove(ARTWORK);
		const { trace } = reading;
		expect(trace.falseMatches).toBe(0);
		expect(trace.births).toBeGreaterThan(0);
		expect(trace.refusedOld).toBeGreaterThan(0);
		expect(trace.refusedInHoleCore).toBeGreaterThan(0);
		expect(trace.matchedArea).toBeGreaterThan(0);
		expect(trace.initialError).toBeLessThan(1e-9);
		expect(trace.finalError).toBe(0);
		expect(trace.missingInverse).toBe(0);
		// The moved Opening reshapes both sides: they survive and are touched.
		expect(trace.pieces.every((piece) => piece.mapEligible && !piece.physicallyUnchanged)).toBe(true);
		expect(trace.touchedRoleKeys).toEqual(trace.pieces.map((piece) => piece.role).sort());
		expect(new Set(trace.pieces.map((piece) => piece.class))).toEqual(new Set(['isometry']));
		expect(trace.pieces.every((piece) => piece.inverseEligible && piece.worstMetricError <= 1e-7)).toBe(true);
		for (const reconstruction of [trace.meshReconstruction.before, trace.meshReconstruction.after]) {
			expect(reconstruction.refused).toBe(0);
			expect(reconstruction.persistent + reconstruction.revisionLocal).toBe(reconstruction.triangles);
			expect(reconstruction.revisionLocal).toBeGreaterThan(0);
			expect(reconstruction.worstVertexError).toBeLessThan(1e-5);
		}
		expect(trace.rayWitness.checked).toBeGreaterThan(1000);
		expect(trace.rayWitness.mismatched).toBe(0);
		expect(trace.rayWitness.worstPhase).toBeLessThan(1e-5);
		expect(trace.rayWitness.worstPosition).toBeLessThan(1e-5);
		expect(trace.rayWitness.worstNormal).toBeLessThan(1e-5);
		expect(trace.rayWitness.worstDerivative).toBeLessThan(1e-4);
		expect(reading.overlay).toMatch(/^<svg /);
		if (process.env.S1_WRITE_EVIDENCE === '1') {
			mkdirSync(EVIDENCE, { recursive: true });
			const { milliseconds: _volatile, ...work } = trace.work;
			writeFileSync(join(EVIDENCE, 'study-window-remap-trace.json'), `${JSON.stringify({ ...trace, work }, null, '\t')}\n`);
			writeFileSync(join(EVIDENCE, 'study-window-chart-overlay.svg'), reading.overlay);
		}
	});

	it('reads the Stele extent and scale edit through kernel provenance', { timeout: 60_000 }, async () => {
		const reading = await readStudySteleEdit(ARTWORK);
		expect(reading.mapped).toBeGreaterThan(0);
		expect(reading.births).toBeGreaterThan(0);
		expect(reading.finalError).toBe(0);
		expect(reading.missingInverse).toBe(0);
		expect(reading.touchedRoleKeys).toEqual(Object.keys(reading.classes).sort());
		expect(reading.authoredMapResidual).toBeLessThan(1e-9);
		expect(reading.meshReconstruction.refused).toBe(0);
		expect(reading.meshReconstruction.persistent).toBe(reading.meshReconstruction.triangles);
		expect(reading.meshReconstruction.worstVertexError).toBeLessThan(1e-5);
		expect(new Set(Object.values(reading.classes))).toEqual(new Set(['deformation']));
		if (process.env.S1_WRITE_EVIDENCE === '1')
			writeFileSync(join(EVIDENCE, 'study-stele-remap-trace.json'), `${JSON.stringify(reading, null, '\t')}\n`);
	});

	it('leaves the Study recipe and its save bytes untouched', { timeout: 60_000 }, async () => {
		const first = await buildStudyProject({ projectId: 'project-s1-reader', artworkAssetId: ARTWORK });
		await readStudyWindowMove(ARTWORK);
		await readStudySteleEdit(ARTWORK);
		const second = await buildStudyProject({ projectId: 'project-s1-reader', artworkAssetId: ARTWORK });
		expect(serializeProjectEnvelope(second.project)).toBe(serializeProjectEnvelope(first.project));
	});
});
