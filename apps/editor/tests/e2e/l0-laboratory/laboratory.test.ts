/**
 * L0 · Light Laboratory contract.
 *
 * Deterministic, Node-only checks: queries and readings are interpretable, raw
 * evidence round-trips, accepted edits replay with exact revision identity, the
 * production LF5 producer meets the closed-form constant-sky plane and sealed
 * room within the LF5 thresholds, and every deliberate candidate, world or
 * reading error is caught by those closed forms. The high-sample Python
 * reference and export audit are offline (`run.ts qualify`); CI never runs them.
 */
import { describe, expect, it } from 'vitest';
import { compareReadings, gate } from './compare';
import { EXPORT_FAULTS, exportWorld, TRIANGLE_STRIDE } from './export';
import { buildFixture, type Fixture } from './fixtures';
import { readQuery, readReceiver, runCandidate, type CandidateFault } from './producer';
import { percentile, validateQuery, validateReading, type OpticalReading } from './query';
import { decodeRaw, encodeRaw, rawRow } from './raw';
import { EDIT_SEQUENCES, replay, replayIdentityIssues } from './replay';
import { analyticReadings } from './run';
import { evaluateWorld, type WorldFault } from './world';

const EPOCH = { sourceContentId: 'test', revisionId: 'test' };
/** Each case evaluates the production World and LF5 field in Node (about 1–2 s alone). */
const EVALUATION = { timeout: 30_000 };

async function closedFormGate(fixture: Fixture, faults: { world?: WorldFault; candidate?: CandidateFault } = {}) {
	const world = await evaluateWorld(fixture.project, faults.world ?? 'none');
	const field = runCandidate(world, fixture.sources, faults.candidate ?? 'none');
	const readings = fixture.queries.map((query) => readQuery(field, world, query, EPOCH, faults.candidate ?? 'none').reading);
	const comparisons = compareReadings({
		fixture: { queries: fixture.queries.filter((q) => fixture.expectations[q.id]), normalizers: fixture.normalizers },
		candidate: readings,
		reference: analyticReadings(fixture, EPOCH),
	});
	return { gate: gate(comparisons), comparisons, readings };
}

describe('L0 queries, readings and raw evidence', () => {
	it('admits every fixture query and refuses malformed ones', async () => {
		for (const id of ['furnace-plane', 'sealed-room', 'lf1-study'] as const) {
			const fixture = await buildFixture(id);
			for (const query of fixture.queries) expect(validateQuery(query), query.id).toEqual([]);
		}
		const fixture = await buildFixture('furnace-plane');
		const query = fixture.queries[0]!;
		expect(validateQuery({ ...query, side: [0, 2, 0] }).map((i) => i.path)).toContain('side');
		expect(validateQuery({ ...query, frame: 'z-up' as never }).map((i) => i.path)).toContain('frame');
	});

	it('never relabels a relative reading as measured lux', async () => {
		const { readings } = await closedFormGate(await buildFixture('furnace-plane'));
		const reading = readings[0]!;
		expect(validateReading(reading)).toEqual([]);
		const relabelled: OpticalReading = { ...reading, units: { ...reading.units, quantity: 'lx' } };
		expect(validateReading(relabelled).map((i) => i.path)).toEqual(['units']);
	});

	it('round-trips scene-linear FP32 with its header and reads one row', () => {
		const values = Float32Array.from([1, 2.5, -3, Math.PI, 1e-8, 65504]);
		const bytes = encodeRaw({ version: 'l0-raw-f32@1', shape: [2, 3], components: ['r', 'g', 'b'], quantity: 'q', units: 'relative', frame: 'f', stage: 's' }, values);
		const decoded = decodeRaw(bytes);
		expect(Array.from(decoded.values)).toEqual(Array.from(values));
		expect(rawRow(decoded, 1)).toEqual({ r: Math.fround(Math.PI), g: Math.fround(1e-8), b: 65504 });
	});

	it('uses the nearest-rank percentile the reference uses', () => {
		expect(percentile([5, 1, 4, 2, 3], 0.5)).toBe(3);
		expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20], 0.95)).toBe(19);
	});
});

describe('L0 controls through the production LF5 producer', EVALUATION, () => {
	it('reproduces the unit-albedo constant-sky plane within the LF5 band', async () => {
		const { gate: result, comparisons } = await closedFormGate(await buildFixture('furnace-plane'));
		expect(result, JSON.stringify(comparisons)).toBe('pass');
		const outgoing = comparisons.find((c) => c.queryId === 'plane-top-outgoing')!;
		expect(Math.abs(outgoing.candidate.mean - 1)).toBeLessThan(0.01);
	});

	it('keeps the sealed room black within 1% of the equally oriented exposed signal', async () => {
		const { gate: result, comparisons } = await closedFormGate(await buildFixture('sealed-room'));
		expect(result, JSON.stringify(comparisons)).toBe('pass');
		for (const sealed of comparisons.filter((c) => c.role === 'sealed')) {
			expect(sealed.candidate.median).toBeLessThanOrEqual(0.01 * Math.PI);
			expect(sealed.candidate.p95).toBeLessThanOrEqual(0.01 * Math.PI);
		}
	});

	it.each([
		['duplicated source', { candidate: 'duplicate-source' }],
		['radiometric unit scale', { candidate: 'radiometric-scale-pi' }],
		['Z-up axis orientation', { world: 'z-up' }],
		['centimetre geometry units', { world: 'centimetres' }],
	] as const)('detects a deliberate %s', async (_name, faults) => {
		const { gate: result, comparisons } = await closedFormGate(await buildFixture('sealed-room'), faults);
		expect(result).toBe('fail');
		expect(comparisons.some((c) => c.verdict === 'fail')).toBe(true);
	});

	it('reports a receiver the producer does not cover instead of a dark value', async () => {
		const fixture = await buildFixture('lf1-study');
		const world = await evaluateWorld(fixture.project);
		const field = runCandidate(world, fixture.sources);
		const east = readQuery(field, world, fixture.queries.find((q) => q.id === 'study-east-wall-outer')!, EPOCH).reading;
		expect(east.coverage.supported).toBe(0);
		expect(readReceiver(field, [3, 0, 2.5], [0, -1, 0])).toBeNull();
		expect(world.unsupported.some((u) => u.startsWith('scene-entity:light:'))).toBe(true);
	});
});

describe('L0 accepted-edit replay and revision identity', EVALUATION, () => {
	it('identifies every accepted revision, restores exact content on Undo/Redo and reopens cold', async () => {
		const fixture = await buildFixture('lf1-study');
		const records = await replay(fixture.project, EDIT_SEQUENCES['study-l0']!);
		expect(records.map((r) => r.outcome)).toEqual(['admitted', ...Array(5).fill('accepted'), ...Array(4).fill('restored')]);
		expect(replayIdentityIssues(records)).toEqual([]);
		expect(new Set(records.map((r) => r.revisionId)).size).toBe(records.length);
		// seal/open and off/on return to the same content; Undo/Redo land on the model's prediction
		expect(records[3]!.sourceContentId).toBe(records[1]!.sourceContentId);
		expect(records[5]!.sourceContentId).toBe(records[1]!.sourceContentId);
		expect(records[6]!.sourceContentId).toBe(records[4]!.sourceContentId);
		// a corrupted history is caught
		const broken = records.map((r, i) => (i === 7 ? { ...r, sourceContentId: records[2]!.sourceContentId } : r));
		expect(replayIdentityIssues(broken)).not.toEqual([]);
	});

	it('changes the reading where the edit changes the world', async () => {
		const fixture = await buildFixture('lf1-study');
		const records = await replay(fixture.project, EDIT_SEQUENCES['study-l0']!);
		const centre = fixture.queries.find((q) => q.id === 'study-floor-centre')!;
		const read = async (ordinal: number) => {
			const world = await evaluateWorld(records[ordinal]!.envelope);
			return readQuery(runCandidate(world, fixture.sources), world, centre, EPOCH).reading.mean;
		};
		const closed = await read(1);
		const open = await read(2);
		// The open 6 × 5 m lid above 3 m walls subtends about half the floor centre's sky.
		expect(open).toBeGreaterThan(0.4 * Math.PI);
		expect(open).toBeGreaterThan(5 * closed);
		expect(closed).toBeLessThan(0.2 * Math.PI);
		expect(await read(3)).toBe(closed);
	});
});

describe('L0 evaluated-world export', EVALUATION, () => {
	it('writes the triangles the candidate integrates, in metres, with participants and cameras', async () => {
		const fixture = await buildFixture('lf1-study');
		const world = await evaluateWorld(fixture.project);
		const { header, triangles } = exportWorld({ fixture, envelope: fixture.project, world, epoch: EPOCH, file: 'world.f32' });
		const decoded = decodeRaw(triangles);
		expect(decoded.header.shape).toEqual([world.snapshot.triangles.length, TRIANGLE_STRIDE]);
		expect(rawRow(decoded, 0).ax).toBe(Math.fround(world.snapshot.triangles[0]!.a[0]));
		expect(header.cameras.map((c) => c.id)).toEqual(fixture.project.units.camera.data.views.map((v) => v.id));
		expect(header.participants.every((p) => p.coverage === 'opaque')).toBe(true);
		const owners = new Set(Array.from({ length: header.triangles.count }, (_, t) => decoded.values[t * TRIANGLE_STRIDE + 9]));
		expect(owners.size).toBe(header.participants.length);
	});

	it.each(EXPORT_FAULTS)('applies the deliberate %s only to what is written', async (fault) => {
		const fixture = await buildFixture('sealed-room');
		const world = await evaluateWorld(fixture.project);
		const clean = exportWorld({ fixture, envelope: fixture.project, world, epoch: EPOCH, file: 'world.f32' });
		const faulty = exportWorld({ fixture, envelope: fixture.project, world, epoch: EPOCH, file: 'world.f32', fault });
		expect(faulty.header.lengthUnit).toBe('m');
		expect(faulty.header.handedness).toBe(1);
		if (fault === 'duplicate-source') {
			expect(faulty.header.sources).toHaveLength(2);
			expect(faulty.triangles).toEqual(clean.triangles);
		} else {
			expect(faulty.triangles).not.toEqual(clean.triangles);
			expect(faulty.header.sources).toEqual(clean.header.sources);
		}
	});
});
