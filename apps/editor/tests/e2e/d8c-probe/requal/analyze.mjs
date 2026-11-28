#!/usr/bin/env node
/**
 * Contribution analysis: pairs every On capture with its matched Off control
 * (same candidate, variant, World, view, sky, ceiling, floor, backend) and
 * recomputes all region metrics from the stored PNGs and masks.
 *
 *   node analyze.mjs <evidence-dir> [filter-substring]   → <evidence-dir>/analysis.json + table on stdout
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng } from './png.mjs';
import { classify, regionMetrics } from './metrics.mjs';

const [dir, filter = ''] = process.argv.slice(2);
const GEOMETRY_KEYS = ['candidate', 'world', 'view', 'ceiling', 'floor', 'paint', 'variant'];
const rows = readFileSync(join(dir, 'results.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const masks = new Map();
function metricsOf(r) {
	const maskKey = `${r.backend}|${GEOMETRY_KEYS.map((k) => r.params[k] ?? '').join('|')}`;
	if (!masks.has(maskKey)) {
		const file = join(dir, 'mask', `${maskKey.replaceAll('|', '__')}.png`);
		masks.set(maskKey, existsSync(file) ? classify(decodePng(readFileSync(file))) : null);
	}
	const classes = masks.get(maskKey);
	if (!classes) return r.metrics;
	return regionMetrics(decodePng(readFileSync(join(dir, 'png', `${r.key.replace('@', '__')}.png`))), classes);
}
const ctrlKey = (r) => [r.params.candidate, r.params.variant ?? 'stripped', r.params.world, r.params.view, r.params.sky ?? '', r.params.ceiling ?? '', r.params.floor ?? '', r.params.paint ?? '', r.params.nudge ?? '', r.backend].join('|');
const offs = new Map();
const ons = [];
for (const r of rows) {
	if (r.status !== 'ready') continue;
	r.m = metricsOf(r);
	if (r.params.state === 'off') offs.set(ctrlKey(r), r);
	else ons.push(r);
}
const SURFACES = ['wall', 'ceiling', 'receiver', 'floor'];
const d = (on, off, region) => (on[region]?.n && off?.[region]?.n ? +(on[region].meanLin - off[region].meanLin).toFixed(4) : null);
const out = [];
for (const r of ons) {
	if (filter && !r.id.includes(filter)) continue;
	const off = offs.get(ctrlKey(r))?.m;
	const entry = { id: r.id, backend: r.backend, params: r.params, hasOff: off !== undefined };
	entry.delta = Object.fromEntries(['fixture', ...SURFACES].map((k) => [k, d(r.m, off, k)]));
	entry.white = Object.fromEntries(SURFACES.map((k) => [k, r.m[k]?.white ?? null]));
	entry.fixture = r.m.fixture?.n ? { L: r.m.fixture.meanLin, p50: r.m.fixture.p50, p95: r.m.fixture.p95, crushed: r.m.fixture.crushed, white: r.m.fixture.white } : null;
	entry.fixtureOff = off?.fixture?.n ? { L: off.fixture.meanLin, crushed: off.fixture.crushed } : null;
	entry.frameWhite = r.m.frame.white;
	out.push(entry);
}
writeFileSync(join(dir, filter ? `analysis-${filter}.json` : 'analysis.json'), JSON.stringify(out, null, 1));

// Compact table: one line per configuration × stop, views side by side.
const configOf = (id) => id.replace(/-x[\d.]+-(close|room|range|under)$/, '');
const stopOf = (id) => id.match(/-x([\d.]+)-/)?.[1] ?? '-';
const groups = new Map();
for (const e of out) {
	const key = `${configOf(e.id)}@${e.backend}|${stopOf(e.id)}`;
	if (!groups.has(key)) groups.set(key, {});
	groups.get(key)[e.params.view] = e;
}
const f = (v) => (v === null || v === undefined ? '   –  ' : (v >= 0 ? ' ' : '') + v.toFixed(3));
const p = (v) => (v === null || v === undefined ? '  – ' : (v * 100).toFixed(1).padStart(4));
const maxWhite = (e) => (e ? Math.max(...SURFACES.map((k) => e.white[k] ?? 0)) : null);
console.log('config@backend | stop | range ΔL floor recv wall | close ΔL ceil wall | fix L / crushed% (close) | max surface white% close room range');
let last = '';
for (const [key, views] of groups) {
	const [config, stop] = key.split('|');
	if (config !== last) console.log(`\n${config}`);
	last = config;
	const { close, room, range } = views;
	console.log(
		`  x${stop.padEnd(4)} | ${f(range?.delta.floor)} ${f(range?.delta.receiver)} ${f(range?.delta.wall)} | ${f(close?.delta.ceiling)} ${f(close?.delta.wall)} | ${f(close?.fixture?.L)} / ${p(close?.fixture?.crushed)} | ${p(maxWhite(close))} ${p(maxWhite(room))} ${p(maxWhite(range))}`
	);
}
