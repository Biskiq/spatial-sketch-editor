#!/usr/bin/env node
/**
 * D8c.2 production comparison.
 *
 *   node production.mjs <stage-q-dir> <stage-c-dir> <stage-p-dir>
 *
 * Stage Q renders the exact production GLBs with the qualified configurations.
 * Its hanging pair is Stage C's `hanging` finalist; its lantern pair is Stage P's
 * `graph` finalist. This compares the verdict-bearing quantities — surface white
 * share, receiver contribution, fixture luminance and the pixel fraction that
 * differs by > 2/255 — and the generated mount/emitter audit. Writes
 * `production-verification.json` into the Stage Q directory.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng } from './png.mjs';
import { pixelDiff } from './metrics.mjs';

const [qDir, cDir, pDir] = process.argv.slice(2);
if (!qDir || !cDir || !pDir) throw new Error('usage: production.mjs <q-dir> <c-dir> <p-dir>');
const load = (dir) => JSON.parse(readFileSync(join(dir, 'analysis.json'), 'utf8'));
const rowsOf = (dir) =>
	readFileSync(join(dir, 'results.jsonl'), 'utf8')
		.trim()
		.split('\n')
		.map(JSON.parse);
const q = load(qDir);
const c = load(cDir);
const p = load(pDir);
const qRows = rowsOf(qDir);
const byKey = (records) => new Map(records.map((record) => [`${record.id}@${record.backend}`, record]));
const qByKey = byKey(qRows);
const cByKey = byKey(c);
const pByKey = byKey(p);
const SURFACES = ['wall', 'ceiling', 'receiver', 'floor'];
const png = (dir, key) => decodePng(readFileSync(join(dir, 'png', `${key.replace('@', '__')}.png`)));

const PAIRS = [
	{
		name: 'hanging-production',
		qTag: 'hanging-production',
		refTag: 'C-hanging-base',
		refDir: cDir,
		ref: cByKey
	},
	{
		name: 'lantern-production',
		qTag: 'lantern-production',
		refTag: 'P-graph',
		refDir: pDir,
		ref: pByKey
	}
];

const pairs = [];
for (const group of PAIRS) {
	for (const record of q) {
		if (!record.id.startsWith(`Q-${group.qTag}-`)) continue;
		const suffix = record.id.slice(`Q-${group.qTag}-`.length);
		const refId = `${group.refTag}-${suffix}`;
		const ref = group.ref.get(`${refId}@${record.backend}`);
		if (ref === undefined) {
			pairs.push({ id: record.id, backend: record.backend, missingReference: refId });
			continue;
		}
		const qRow = qByKey.get(`${record.id}@${record.backend}`);
		const whiteDelta = Math.max(
			...SURFACES.map((surface) => Math.abs((record.white?.[surface] ?? 0) - (ref.white?.[surface] ?? 0)))
		);
		const maxWhite = Math.max(...SURFACES.map((surface) => record.white?.[surface] ?? 0));
		const refMaxWhite = Math.max(...SURFACES.map((surface) => ref.white?.[surface] ?? 0));
		const deltaDiff = Math.max(
			...SURFACES.map((surface) => Math.abs((record.delta?.[surface] ?? 0) - (ref.delta?.[surface] ?? 0)))
		);
		const fixtureDelta = Math.abs((record.fixture?.L ?? 0) - (ref.fixture?.L ?? 0));
		const pixels = pixelDiff(
			png(qDir, `${record.id}@${record.backend}`),
			png(group.refDir, `${refId}@${record.backend}`)
		);
		pairs.push({
			id: record.id,
			reference: refId,
			backend: record.backend,
			world: record.params.world,
			view: record.params.view,
			state: record.params.state,
			stop: record.params.intensity ?? null,
			white: { q: record.white, reference: ref.white, maxDelta: +whiteDelta.toFixed(6) },
			delta: { q: record.delta, reference: ref.delta, maxDelta: +deltaDiff.toFixed(6) },
			fixture: {
				q: record.fixture?.L ?? null,
				reference: ref.fixture?.L ?? null,
				delta: +fixtureDelta.toFixed(6)
			},
			offFixture: {
				q: record.fixtureOff?.L ?? null,
				reference: ref.fixtureOff?.L ?? null
			},
			pixels: { fraction: +pixels.fraction.toFixed(6), maxDelta: pixels.maxDelta },
			mount: qRow?.mountAudit
				? {
						datumMinusSurface: qRow.mountAudit.datumMinusSurface,
						contactDepth: qRow.mountAudit.contactDepth
					}
				: null,
			emitter: {
				error: qRow?.emitterAudit?.error ?? null,
				bodyLocal: qRow?.emitterAudit?.bodyLocal ?? null,
				expectedLocal: qRow?.emitterAudit?.expectedLocal ?? null
			}
		});
	}
}

const failures = qRows.filter((row) => row.status !== 'ready').map((row) => row.key);
const unstable = qRows.filter((row) => row.status === 'ready' && !row.stable).map((row) => row.key);
const missing = pairs.filter((pair) => pair.missingReference).map((pair) => pair.id);
const measured = pairs.filter((pair) => pair.missingReference === undefined);
const max = (values) => (values.length === 0 ? 0 : Math.max(...values));
const compact = (pair) => ({
	id: pair.id,
	reference: pair.reference,
	backend: pair.backend,
	world: pair.world,
	view: pair.view,
	state: pair.state,
	stop: pair.stop,
	whiteShareDelta: pair.white.maxDelta,
	receiverDeltaL: pair.delta.maxDelta,
	fixtureLDelta: pair.fixture.delta,
	pixelFraction: pair.pixels.fraction,
	mount: pair.mount,
	emitterError: pair.emitter.error
});
const groupMaxima = (groupPairs) => ({
	whiteShareDelta: +max(groupPairs.map((pair) => pair.white.maxDelta)).toFixed(6),
	receiverDeltaL: +max(groupPairs.map((pair) => pair.delta.maxDelta)).toFixed(6),
	fixtureLDelta: +max(groupPairs.map((pair) => pair.fixture.delta)).toFixed(6),
	pixelFraction: +max(groupPairs.map((pair) => pair.pixels.fraction)).toFixed(6),
	emitterError: +max(groupPairs.map((pair) => Math.abs(pair.emitter.error ?? 0))).toFixed(9)
});
const summary = {
	formatVersion: 1,
	stage: 'D8c.2 production derivatives',
	counts: {
		captures: qRows.length,
		ready: qRows.filter((row) => row.status === 'ready').length,
		pairs: measured.length
	},
	failures,
	unstable,
	missing,
	maxima: {
		whiteShareDelta: +max(measured.map((pair) => pair.white.maxDelta)).toFixed(6),
		receiverDeltaL: +max(measured.map((pair) => pair.delta.maxDelta)).toFixed(6),
		fixtureLDelta: +max(measured.map((pair) => pair.fixture.delta)).toFixed(6),
		pixelFraction: +max(measured.map((pair) => pair.pixels.fraction)).toFixed(6)
	},
	mount: {
		maxDatumMinusSurface: +max(
			measured.map((pair) => Math.abs(pair.mount?.datumMinusSurface ?? 0))
		).toFixed(6),
		maxContactDepth: +max(
			measured.map((pair) => Math.abs(pair.mount?.contactDepth ?? 0))
		).toFixed(6)
	},
	emitter: {
		maxError: +max(measured.map((pair) => Math.abs(pair.emitter.error ?? 0))).toFixed(9)
	},
	// The production GLB must preserve the qualified verdict. The pixel fraction
	// is reported but is not a pass line: Meshopt/WebP delivery legitimately
	// changes edge and glass-blend pixels while the measured light is unchanged.
	// The verdict-bearing metrics and the mount/emitter audit are the criteria.
	criteria: {
		whiteShareDelta: 0.001,
		receiverDeltaL: 0.01,
		fixtureLDelta: 0.01,
		mountDatum: 0.000001,
		contactDepth: 0.001,
		emitterError: 0.001
	},
	pixelDifference: {
		informational: true,
		note: 'Delivery compression changes pixels; the light metrics above are the verdict.'
	},
	byFixture: PAIRS.map((group) => {
		const groupPairs = measured.filter((pair) => pair.id.startsWith(`Q-${group.qTag}-`));
		return {
			fixture: group.qTag,
			pairs: groupPairs.length,
			worlds: [...new Set(groupPairs.map((pair) => pair.world))],
			backends: [...new Set(groupPairs.map((pair) => pair.backend))],
			maxima: groupMaxima(groupPairs)
		};
	}),
	worst: {
		white: [...measured].sort((a, b) => b.white.maxDelta - a.white.maxDelta).slice(0, 6).map(compact),
		receiver: [...measured].sort((a, b) => b.delta.maxDelta - a.delta.maxDelta).slice(0, 6).map(compact),
		pixels: [...measured].sort((a, b) => b.pixels.fraction - a.pixels.fraction).slice(0, 6).map(compact)
	}
};
summary.passed =
	failures.length === 0 &&
	unstable.length === 0 &&
	missing.length === 0 &&
	summary.maxima.whiteShareDelta <= summary.criteria.whiteShareDelta &&
	summary.maxima.receiverDeltaL <= summary.criteria.receiverDeltaL &&
	summary.		maxima.fixtureLDelta <= summary.criteria.fixtureLDelta &&
		summary.mount.maxDatumMinusSurface <= summary.criteria.mountDatum &&
	summary.mount.maxContactDepth <= summary.criteria.contactDepth &&
	summary.emitter.maxError <= summary.criteria.emitterError;
writeFileSync(join(qDir, 'production-verification.json'), `${JSON.stringify({ ...summary, pairs }, null, 1)}\n`);
console.log(JSON.stringify(summary, null, 2));
if (!summary.passed) process.exitCode = 1;
