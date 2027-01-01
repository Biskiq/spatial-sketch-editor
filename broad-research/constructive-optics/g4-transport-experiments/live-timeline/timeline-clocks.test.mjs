// node --test timeline-clocks.test.mjs — no browser, driver or cached study needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { measureStep, observeDraws } from './timeline-clocks.mjs';

const before = { canvasId: 1, published: 4, finals: 1, generation: 'old/1', epoch: 'E' };
const presented = { pass: 5, generation: 'new/1', epoch: 'E', version: 'v', interim: false, final: false, spp: 1 };
const current = { ...before, published: 5, generation: 'new/1', version: 'v', status: 'published', shown: true, running: false, presented };
const final = { ...current, terminal: true, finals: 2, presented: { ...presented, final: true, spp: 64 } };
const measure = (s) => measureStep('move', before, s);

test('a previous final, even with the same generation suffix, cannot settle an edit', () => {
	assert.equal(measure(current).lit, true);
	assert.equal(measure(current).settled, false);
	assert.equal(measure({ ...current, finals: 2 }).settled, false);
	assert.equal(measure({ ...final, finals: 1 }).settled, false);
	assert.equal(measure(final).settled, true);
});

test('publication, a drawn prefix and finished light are separate', () => {
	const pending = measure({ ...current, presented: null });
	assert.equal(pending.first, true);
	assert.equal(pending.traced, false);
	const prefix = measure({ ...final, presented: { ...final.presented, interim: true } });
	assert.equal(prefix.traced, true);
	assert.equal(prefix.lit, false);
	assert.equal(measure({ ...final, running: true }).settled, false);
});

test('the draw must match this visible pass, generation, version and epoch', () => {
	for (const wrong of [{ pass: 4 }, { generation: 'old/1' }, { epoch: 'F' }, { version: 'other' }])
		assert.equal(measure({ ...final, presented: { ...final.presented, ...wrong } }).traced, false);
	assert.equal(measure({ ...final, shown: false }).lit, false);
	assert.equal(measure({ ...final, generation: before.generation }).first, false);
});

test('a worker that broke, or light without terminal evidence, never settles', () => {
	const broken = measure({ ...final, reason: 'worker-caustic-error: Invalid string length' });
	assert.equal(broken.failure, 'worker-caustic-error: Invalid string length');
	assert.equal(measure({ ...final, terminal: false }).settled, false);
	assert.equal(measure({ ...final, reason: 'field-noise-missed' }).failure, null);
	assert.equal(measure({ ...final, reason: 'field-noise-missed' }).settled, true);
});

test('a remounted surface restarts counters and a camera edit needs a new pass only', () => {
	const s = { ...final, canvasId: 2, finals: 1, published: 1, presented: { ...final.presented, pass: 1 } };
	assert.equal(measureStep('stage', before, s).settled, true);
	assert.equal(measureStep('camera', { ...before, generation: s.generation }, final).settled, true);
	assert.equal(measureStep('camera', final, final).lit, false);
});

test('a refusal survives subsequent passes, previous failures stay with their step', () => {
	const viewFailure = { pass: 5, reason: 'gpu-view-refused:gpu-error' };
	assert.equal(measure({ ...final, published: 6, viewFailure }).failure, viewFailure.reason);
	assert.equal(measure({ ...final, viewFailure: { ...viewFailure, pass: 4 } }).failure, null);
	assert.equal(measure({ ...final, wrong: 1 }).failure, 'wrong-epoch');
});

test('the harness can still observe the actual Stage and rejects ambiguous injection', () => {
	const stage = readFileSync(new URL('../../../../apps/editor/src/lib/render/transport/stage.ts', import.meta.url), 'utf8');
	assert.match(observeDraws(stage), /probeStats\.presented =/);
	assert.throws(() => observeDraws(stage + stage), /ambiguous/);
});
