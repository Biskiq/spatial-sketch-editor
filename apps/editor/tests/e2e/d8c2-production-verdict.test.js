import { describe, expect, it } from 'vitest';
import {
	EXPECTED_CAPTURES,
	EXPECTED_GROUPS,
	EXPECTED_PAIRS,
	assessProduction
} from './d8c-probe/requal/production-verdict.mjs';

const SURFACES = ['wall', 'ceiling', 'receiver', 'floor'];
const WHITE = { wall: 0.1, ceiling: 0.2, receiver: 0.3, floor: 0.1 };
const DELTA = { wall: 0.01, ceiling: 0.02, receiver: 0.003, floor: 0.01 };

/** @returns {{ runs: any[], measurements: any[], references: Map<string, any[]> }} */
function fixtureRows() {
	const runs = [];
	const measurements = [];
	/** @type {Map<string, any[]>} */
	const references = new Map([
		['C-hanging-base', []],
		['P-graph', []]
	]);
	for (const group of EXPECTED_GROUPS) {
		const refRows = references.get(group.referenceTag);
		if (refRows === undefined) throw new Error(`missing ${group.referenceTag} reference rows`);
		for (const world of group.worlds) {
			for (const view of group.views) {
				for (const backend of group.backends) {
					const offId = `Q-${group.tag}-off-${world}-${view}`;
					const baseParams = {
						candidate: group.candidate,
						world,
						view,
						variant: 'production'
					};
					runs.push({
						key: `${offId}@${backend}`,
						id: offId,
						backend,
						params: { ...baseParams, state: 'off' },
						status: 'ready',
						stable: true,
						mountAudit: { datumMinusSurface: 0, contactDepth: 0 },
						emitterAudit: { error: 0, bodyLocal: [0, 0, 0], expectedLocal: [0, 0, 0] }
					});
					measurements.push({
						id: offId,
						backend,
						params: { ...baseParams, state: 'off' }
					});
					for (const stop of group.stops) {
						const id = `Q-${group.tag}-x${stop}-${world}-${view}`;
						const onParams = { ...baseParams, state: 'on', intensity: '3.141593' };
						const refId = `${group.referenceTag}-x${stop}-${world}-${view}`;
						runs.push({
							key: `${id}@${backend}`,
							id,
							backend,
							params: onParams,
							status: 'ready',
							stable: true,
							mountAudit: { datumMinusSurface: 0, contactDepth: 0 },
							emitterAudit: { error: 0, bodyLocal: [0, 0, 0], expectedLocal: [0, 0, 0] }
						});
						measurements.push({
							id,
							backend,
							params: onParams,
							white: { ...WHITE },
							delta: { ...DELTA },
							fixture: { L: 0.2 },
							fixtureOff: { L: 0.01 }
						});
						refRows.push({
							id: refId,
							backend,
							params: {
								candidate: group.referenceCandidate,
								variant: group.referenceVariant,
								world,
								view,
								state: 'on'
							},
							white: { ...WHITE },
							delta: { ...DELTA },
							fixture: { L: 0.2 },
							fixtureOff: { L: 0.01 }
						});
					}
				}
			}
		}
	}
	return { runs, measurements, references };
}

const pixelDiffFor = () => ({ fraction: 0.01, maxDelta: 4 });

/** @param {{ runs: any[], measurements: any[], references: Map<string, any[]> }} data */
function assess(data) {
	return assessProduction({ ...data, pixelDiffFor });
}

/**
 * @param {any[]} rows
 * @param {string} id
 * @param {string | null} [backend]
 */
function removeById(rows, id, backend = null) {
	const index = rows.findIndex((row) => row.id === id && (backend === null || row.backend === backend));
	expect(index).toBeGreaterThanOrEqual(0);
	rows.splice(index, 1);
}

describe('D8c.2 production verdict', () => {
	it('passes the complete fixed matrix', () => {
		const data = fixtureRows();
		const { summary, pairs } = assess(data);
		expect(summary.passed).toBe(true);
		expect(summary.reasons).toEqual([]);
		expect(summary.counts).toMatchObject({
			captures: EXPECTED_CAPTURES,
			expectedCaptures: EXPECTED_CAPTURES,
			presentCaptures: EXPECTED_CAPTURES,
			ready: EXPECTED_CAPTURES,
			stable: EXPECTED_CAPTURES,
			pairs: EXPECTED_PAIRS,
			expectedPairs: EXPECTED_PAIRS
		});
		expect(pairs).toHaveLength(EXPECTED_PAIRS);
		expect(pairs.every((pair) => pair.complete)).toBe(true);
	});

	it('fails an empty run instead of passing vacuously', () => {
		const { summary } = assessProduction({
			runs: [],
			measurements: [],
			references: new Map(),
			pixelDiffFor
		});
		expect(summary.passed).toBe(false);
		expect(summary.counts.presentCaptures).toBe(0);
		expect(summary.coverage.missingCaptures).toHaveLength(EXPECTED_CAPTURES);
		expect(summary.coverage.missingComparisons).toHaveLength(EXPECTED_PAIRS);
		expect(summary.reasons.length).toBeGreaterThan(0);
	});

	it('fails a missing capture', () => {
		const data = fixtureRows();
		const key = 'Q-lantern-production-x1-salon-under@webgpu';
		const index = data.runs.findIndex((row) => row.key === key);
		data.runs.splice(index, 1);
		const { summary } = assess(data);
		expect(summary.passed).toBe(false);
		expect(summary.coverage.missingCaptures).toEqual([key]);
		expect(summary.counts.presentCaptures).toBe(EXPECTED_CAPTURES - 1);
		expect(summary.counts.pairs).toBe(EXPECTED_PAIRS - 1);
	});

	it('fails a capture without an analysis record', () => {
		const data = fixtureRows();
		const key = 'Q-hanging-production-x2-gallery-range@webgl2';
		removeById(data.measurements, key.slice(0, key.indexOf('@')), 'webgl2');
		const { summary } = assess(data);
		expect(summary.passed).toBe(false);
		expect(summary.coverage.missingMeasurements).toEqual([key]);
		expect(summary.counts.pairs).toBe(EXPECTED_PAIRS - 1);
	});

	it('fails a missing production/reference comparison', () => {
		const data = fixtureRows();
		const refRows = data.references.get('P-graph');
		if (refRows === undefined) throw new Error('missing P-graph reference rows');
		removeById(refRows, 'P-graph-x1-salon-under', 'webgpu');
		const { summary } = assess(data);
		expect(summary.passed).toBe(false);
		expect(summary.coverage.missingComparisons).toContain(
			'Q-lantern-production-x1-salon-under <- P-graph-x1-salon-under@webgpu'
		);
		expect(summary.counts.pairs).toBe(EXPECTED_PAIRS - 1);
	});

	it('fails a capture that did not render', () => {
		const data = fixtureRows();
		const key = 'Q-hanging-production-x1-gallery-close@webgl2';
		const run = data.runs.find((row) => row.key === key);
		run.status = 'failed';
		const { summary } = assess(data);
		expect(summary.passed).toBe(false);
		expect(summary.failures).toContain(key);
		expect(summary.counts.pairs).toBe(EXPECTED_PAIRS - 1);
	});

	it('fails an unstable capture', () => {
		const data = fixtureRows();
		const key = 'Q-lantern-production-x0.5-salon-range@webgpu';
		const run = data.runs.find((row) => row.key === key);
		run.stable = false;
		const { summary } = assess(data);
		expect(summary.passed).toBe(false);
		expect(summary.unstable).toContain(key);
		expect(summary.counts.pairs).toBe(EXPECTED_PAIRS - 1);
	});

	it('fails a missing reference set', () => {
		const data = fixtureRows();
		data.references.delete('P-graph');
		const { summary } = assess(data);
		expect(summary.passed).toBe(false);
		expect(summary.reasons).toContain('missing reference set P-graph');
	});

	it('fails an absent mount audit instead of treating it as zero', () => {
		const data = fixtureRows();
		const key = 'Q-hanging-production-x1-salon-close@webgpu';
		const run = data.runs.find((row) => row.key === key);
		delete run.mountAudit;
		const { summary } = assess(data);
		expect(summary.passed).toBe(false);
		expect(summary.audits.missing).toContain(`${key}.mountAudit.datumMinusSurface`);
		expect(summary.audits.missing).toContain(`${key}.mountAudit.contactDepth`);
		expect(summary.counts.pairs).toBe(EXPECTED_PAIRS - 1);
	});

	it('fails an absent emitter audit instead of treating it as zero', () => {
		const data = fixtureRows();
		const key = 'Q-lantern-production-x0.5-gallery-room@webgl2';
		const run = data.runs.find((row) => row.key === key);
		delete run.emitterAudit;
		const { summary } = assess(data);
		expect(summary.passed).toBe(false);
		expect(summary.audits.missing).toContain(`${key}.emitterAudit.error`);
		expect(summary.counts.pairs).toBe(EXPECTED_PAIRS - 1);
	});

	it('fails a non-finite surface measurement', () => {
		const data = fixtureRows();
		const record = data.measurements.find(
			(row) => row.id === 'Q-hanging-production-x1-salon-room'
		);
		record.white.ceiling = Number.NaN;
		const { summary } = assess(data);
		expect(summary.passed).toBe(false);
		expect(summary.nonFinite).toContain(
			'Q-hanging-production-x1-salon-room@webgpu.white.ceiling'
		);
		expect(summary.counts.pairs).toBe(EXPECTED_PAIRS - 1);
	});

	it('fails a non-finite fixture luminance', () => {
		const data = fixtureRows();
		const record = data.measurements.find(
			(row) => row.id === 'Q-lantern-production-x0.25-gallery-close'
		);
		record.fixture.L = Number.POSITIVE_INFINITY;
		const { summary } = assess(data);
		expect(summary.passed).toBe(false);
		expect(summary.nonFinite).toContain(
			'Q-lantern-production-x0.25-gallery-close@webgpu.fixture.L'
		);
		expect(summary.counts.pairs).toBe(EXPECTED_PAIRS - 1);
	});

	it('fails a surface-presence mismatch', () => {
		const data = fixtureRows();
		const record = data.measurements.find(
			(row) => row.id === 'Q-hanging-production-x0.5-salon-under'
		);
		record.white.wall = null;
		const { summary } = assess(data);
		expect(summary.passed).toBe(false);
		expect(summary.reasons).toContain(
			'surface presence differs at Q-hanging-production-x0.5-salon-under@webgpu.white.wall'
		);
	});

	it('fails a duplicate capture row', () => {
		const data = fixtureRows();
		data.runs.push({ ...data.runs[0] });
		const { summary } = assess(data);
		expect(summary.passed).toBe(false);
		expect(summary.coverage.duplicateCaptures).toContain(data.runs[0].key);
	});

	it('fails a verdict-bearing metric beyond its criterion', () => {
		const data = fixtureRows();
		const record = data.measurements.find(
			(row) => row.id === 'Q-hanging-production-x1-gallery-range'
		);
		record.delta.receiver = 0.5;
		const { summary } = assess(data);
		expect(summary.passed).toBe(false);
		/** @type {Array<{ name: string, value: number, limit: number }>} */
		const overCriteria = summary.overCriteria;
		const receiver = overCriteria.find((entry) => entry.name === 'receiverDeltaL');
		expect(receiver?.limit).toBe(0.01);
		expect(receiver?.value).toBeCloseTo(0.497, 12);
	});

	it('fails a wall or ceiling delta beyond tolerance while the receiver is unchanged', () => {
		for (const surface of ['wall', 'ceiling']) {
			const data = fixtureRows();
			const id = 'Q-hanging-production-x1-gallery-range';
			const record = data.measurements.find((row) => row.id === id);
			const refRows = data.references.get('C-hanging-base');
			if (record === undefined || refRows === undefined) {
				throw new Error('missing fixture rows');
			}
			const ref = refRows.find(
				(row) => row.id === 'C-hanging-base-x1-gallery-range' && row.backend === 'webgpu'
			);
			if (ref === undefined) throw new Error('missing reference row');
			expect(record.delta.receiver).toBe(DELTA.receiver);
			expect(ref.delta.receiver).toBe(DELTA.receiver);
			record.delta[surface] = 0.5;
			const { summary, pairs } = assess(data);
			const expected = surface === 'wall' ? 0.49 : 0.48;
			expect(summary.passed).toBe(false);
			expect(summary.maxima.receiverDeltaL).toBeCloseTo(expected, 12);
			/** @type {Array<{ name: string, value: number, limit: number }>} */
			const overCriteria = summary.overCriteria;
			const entry = overCriteria.find((row) => row.name === 'receiverDeltaL');
			expect(entry?.value).toBeCloseTo(expected, 12);
			const pair = pairs.find((row) => row.id === id && row.backend === 'webgpu');
			expect(pair?.delta.receiver.delta).toBe(0);
			expect(pair?.delta.maxDelta).toBeCloseTo(expected, 12);
			expect(summary.worst.receiver[0]).toMatchObject({ id, backend: 'webgpu' });
		}
	});

	it('fails an unreadable pixel comparison', () => {
		const data = fixtureRows();
		const { summary } = assessProduction({
			...data,
			pixelDiffFor: /** @type {(input: { id: string, backend: string }) => { fraction: number, maxDelta: number }} */ (
				({ id, backend }) => {
					if (id === 'Q-lantern-production-x1-salon-under' && backend === 'webgpu') {
						throw new Error('missing png');
					}
					return { fraction: 0.01, maxDelta: 4 };
				}
			)
		});
		expect(summary.passed).toBe(false);
		expect(summary.pixelErrors.length).toBeGreaterThan(0);
		expect(summary.counts.pairs).toBe(EXPECTED_PAIRS - 1);
	});
});
