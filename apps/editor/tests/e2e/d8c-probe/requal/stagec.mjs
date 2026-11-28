#!/usr/bin/env node
/**
 * Stage C summaries (run after `analyze.mjs <dir>` has written analysis.json).
 *
 *   node stagec.mjs <evidence-dir>  → <dir>/stagec-summary.json + tables on stdout
 *
 * - envelope: finalist × World × backend × stop → max surface white per view,
 *   receiver ΔL (range view), fixture L (close).
 * - parity (M5): every id captured on both backends → per-region |ΔL| and the
 *   pixel fraction differing by > 2/255.
 * - repeatability (M6): the nominal close capture vs two independent reloads.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng } from './png.mjs';
import { pixelDiff } from './metrics.mjs';

const [dir] = process.argv.slice(2);
const rows = readFileSync(join(dir, 'results.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const byKey = new Map(rows.map((r) => [r.key, r]));
const analysis = JSON.parse(readFileSync(join(dir, 'analysis.json'), 'utf8'));
const SURFACES = ['wall', 'ceiling', 'receiver', 'floor'];
const REGIONS = ['fixture', ...SURFACES];
const png = (key) => decodePng(readFileSync(join(dir, 'png', `${key.replace('@', '__')}.png`)));
const summary = { failures: rows.filter((r) => r.status !== 'ready').map((r) => ({ key: r.key, status: r.status, error: r.error })) };
summary.unstable = rows.filter((r) => r.status === 'ready' && !r.stable).map((r) => r.key);
summary.count = { total: rows.length, ready: rows.filter((r) => r.status === 'ready').length };

// Envelope.
const parse = (id) => id.match(/^C-([a-z]+)-([a-z0-9.-]+?)-x([\d.]+)-(salon|gallery)-(close|room|range|under)$/);
const env = {};
for (const e of analysis) {
	const m = parse(e.id);
	if (!m || m[2] !== 'base') continue;
	const [, tag, , stop, world, view] = m;
	const k = `${tag}|${world}|${e.backend}|${stop}`;
	env[k] ??= { tag, world, backend: e.backend, stop: +stop, views: {} };
	env[k].views[view] = {
		maxWhite: Math.max(...SURFACES.map((s) => e.white[s] ?? 0)),
		white: e.white,
		delta: e.delta,
		fixtureL: e.fixture?.L ?? null,
		fixtureCrushed: e.fixture?.crushed ?? null,
		fixtureOffL: e.fixtureOff?.L ?? null
	};
}
summary.envelope = Object.values(env).sort((a, b) => (a.tag + a.world + a.backend).localeCompare(b.tag + b.world + b.backend) || a.stop - b.stop);

// Non-base variants (range, shadow, sky, unpainted) with their deltas.
summary.variants = analysis
	.filter((e) => parse(e.id) && parse(e.id)[2] !== 'base' && !parse(e.id)[2].startsWith('rep'))
	.map((e) => ({ id: e.id, backend: e.backend, maxWhite: Math.max(...SURFACES.map((s) => e.white[s] ?? 0)), delta: e.delta, fixtureL: e.fixture?.L ?? null, fixtureOffL: e.fixtureOff?.L ?? null }));

// Parity.
const parity = [];
for (const r of rows) {
	if (r.backend !== 'webgpu' || r.status !== 'ready') continue;
	const other = byKey.get(`${r.id}@webgl2`);
	if (!other || other.status !== 'ready') continue;
	const regions = Object.fromEntries(
		REGIONS.filter((k) => r.metrics[k]?.n && other.metrics[k]?.n).map((k) => [k, +Math.abs(r.metrics[k].meanLin - other.metrics[k].meanLin).toFixed(5)])
	);
	const whiteFlip = SURFACES.some((k) => ((r.metrics[k]?.white ?? 0) > 0) !== ((other.metrics[k]?.white ?? 0) > 0));
	parity.push({ id: r.id, regions, maxRegion: Math.max(0, ...Object.values(regions)), whiteFlip, ...pixelDiff(png(r.key), png(other.key)) });
}
summary.parity = {
	pairs: parity.length,
	maxRegionDelta: Math.max(...parity.map((p) => p.maxRegion)),
	maxFraction: Math.max(...parity.map((p) => p.fraction)),
	medianFraction: parity.map((p) => p.fraction).sort((a, b) => a - b)[Math.floor(parity.length / 2)],
	whiteFlips: parity.filter((p) => p.whiteFlip).map((p) => p.id),
	worst: [...parity].sort((a, b) => b.fraction - a.fraction).slice(0, 8)
};

// Repeatability.
const reps = [];
for (const r of rows) {
	const m = r.id.match(/^C-([a-z]+)-rep(\d)-x([\d.]+)-(salon|gallery)-close$/);
	if (!m || r.status !== 'ready') continue;
	const base = byKey.get(`C-${m[1]}-base-x${m[3]}-${m[4]}-close@${r.backend}`);
	if (!base) continue;
	reps.push({ id: r.id, backend: r.backend, ...pixelDiff(png(base.key), png(r.key)), fixtureDelta: +Math.abs(base.metrics.fixture.meanLin - r.metrics.fixture.meanLin).toFixed(6) });
}
summary.repeatability = { pairs: reps.length, maxFraction: Math.max(...reps.map((p) => p.fraction)), maxDelta: Math.max(...reps.map((p) => p.maxDelta)), rows: reps };

writeFileSync(join(dir, 'stagec-summary.json'), JSON.stringify(summary, null, 1));
const pct = (v) => (v === null || v === undefined ? '  – ' : (v * 100).toFixed(1).padStart(5));
const f = (v) => (v === null || v === undefined ? '   –  ' : v.toFixed(3).padStart(6));
console.log('counts', summary.count, 'failures', summary.failures.length, 'unstable', summary.unstable.length);
console.log('\nfinalist world backend stop | max surface white% close room range under | ΔL range floor recv wall | fix L close (off)');
for (const e of summary.envelope) {
	const v = e.views;
	console.log(`${e.tag.padEnd(9)} ${e.world.padEnd(7)} ${e.backend.padEnd(6)} x${String(e.stop).padEnd(4)} | ${pct(v.close?.maxWhite)} ${pct(v.room?.maxWhite)} ${pct(v.range?.maxWhite)} ${pct(v.under?.maxWhite)} | ${f(v.range?.delta.floor)} ${f(v.range?.delta.receiver)} ${f(v.range?.delta.wall)} | ${f(v.close?.fixtureL)} (${f(v.close?.fixtureOffL)})`);
}
console.log('\nvariants: id backend | max white% | ΔL wall ceil recv floor | fix L (off)');
for (const e of summary.variants) console.log(`${e.id}@${e.backend} | ${pct(e.maxWhite)} | ${f(e.delta.wall)} ${f(e.delta.ceiling)} ${f(e.delta.receiver)} ${f(e.delta.floor)} | ${f(e.fixtureL)} (${f(e.fixtureOffL)})`);
console.log('\nparity', JSON.stringify({ ...summary.parity, worst: summary.parity.worst.map((w) => [w.id, +w.fraction.toFixed(4), w.maxDelta, w.maxRegion]) }));
console.log('repeatability', JSON.stringify({ pairs: reps.length, maxFraction: summary.repeatability.maxFraction, maxDelta: summary.repeatability.maxDelta }));
