#!/usr/bin/env node
/**
 * Lantern alpha-polarity summary (Stage P; run after `analyze.mjs <dir>`).
 *
 *   node polarity.mjs <stage-p-dir>  → <dir>/polarity-summary.json + table on stdout
 *
 * Per variant × World × backend × stop: max surface white per view, fixture L /
 * p95 / crushed share (close) against its Off, and range-view contributions.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir] = process.argv.slice(2);
const analysis = JSON.parse(readFileSync(join(dir, 'analysis.json'), 'utf8'));
const rows = readFileSync(join(dir, 'results.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const SURFACES = ['wall', 'ceiling', 'receiver', 'floor'];
const out = {};
for (const e of analysis) {
	const m = e.id.match(/^P-([a-z]+)-x([\d.]+)-(salon|gallery)-(close|room|range|under)$/);
	if (!m) continue;
	const [, variant, stop, world, view] = m;
	const k = `${variant}|${world}|${e.backend}|${stop}`;
	out[k] ??= { variant, world, backend: e.backend, stop: +stop, views: {} };
	out[k].views[view] = { maxWhite: Math.max(...SURFACES.map((s) => e.white[s] ?? 0)), delta: e.delta, fixture: e.fixture, fixtureOff: e.fixtureOff };
}
const summary = {
	count: { total: rows.length, ready: rows.filter((r) => r.status === 'ready').length, unstable: rows.filter((r) => r.status === 'ready' && !r.stable).length },
	rows: Object.values(out).sort((a, b) => (a.variant + a.world + a.backend).localeCompare(b.variant + b.world + b.backend) || a.stop - b.stop)
};
writeFileSync(join(dir, 'polarity-summary.json'), JSON.stringify(summary, null, 1));
const pct = (v) => (v == null ? '  – ' : (v * 100).toFixed(1).padStart(5));
const f = (v) => (v == null ? '   –  ' : v.toFixed(3).padStart(6));
console.log('counts', summary.count);
console.log('variant  world   backend stop | white% close room range under | fix L (off) crushed | ΔL range floor recv wall');
for (const r of summary.rows) {
	const v = r.views;
	console.log(`${r.variant.padEnd(8)} ${r.world.padEnd(7)} ${r.backend.padEnd(6)} x${String(r.stop).padEnd(4)} | ${pct(v.close?.maxWhite)} ${pct(v.room?.maxWhite)} ${pct(v.range?.maxWhite)} ${pct(v.under?.maxWhite)} | ${f(v.close?.fixture?.L)} (${f(v.close?.fixtureOff?.L)}) ${pct(v.close?.fixture?.crushed)} | ${f(v.range?.delta.floor)} ${f(v.range?.delta.receiver)} ${f(v.range?.delta.wall)}`);
}
