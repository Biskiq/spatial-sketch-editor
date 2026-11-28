#!/usr/bin/env node
/**
 * Contact sheet: a labelled grid of lossless captures.
 *
 *   node sheet.mjs <evidence-dir> <out.png> <columns> <title> <key> [<key> ...]
 *
 * Each key is a results.jsonl key (`<id>@<backend>`); a key of `-` leaves a gap.
 * Each label shows the id, backend and the region metrics that matter for a
 * fixture comparison (fixture, wall, ceiling, receiver, floor mean linear
 * luminance and the wall/ceiling blown-white share).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const [dir, out, columnsArg, title, ...keys] = process.argv.slice(2);
const columns = Number(columnsArg);
const results = new Map(
	readFileSync(join(dir, 'results.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => {
		const r = JSON.parse(l);
		return [r.key, r];
	})
);
const f = (v) => (v === undefined || v === null ? '–' : v.toFixed(3));
const pct = (v) => (v === undefined || v === null ? '–' : `${(v * 100).toFixed(1)}%`);
const cells = keys.map((key) => {
	if (key === '-') return '<figure></figure>';
	const r = results.get(key);
	if (!r) return `<figure><figcaption>missing ${key}</figcaption></figure>`;
	if (r.status !== 'ready') return `<figure><figcaption>${key}: ${r.status} ${r.error ?? ''}</figcaption></figure>`;
	const m = r.metrics;
	const src = 'data:image/png;base64,' + readFileSync(join(dir, 'png', `${key.replace('@', '__')}.png`)).toString('base64');
	return `<figure><img src="${src}"><figcaption><b>${r.id}</b> · ${r.backend}<br>
fix ${f(m.fixture.meanLin)} · wall ${f(m.wall.meanLin)} (white ${pct(m.wall.white)}) · ceil ${f(m.ceiling.meanLin)} (white ${pct(m.ceiling.white)})<br>
recv ${f(m.receiver.meanLin)} · floor ${f(m.floor.meanLin)} · frame white ${pct(m.frame.white)}</figcaption></figure>`;
});
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;padding:14px;background:#1b1b1b;color:#eee;font:12px/1.35 system-ui,sans-serif}
h1{font-size:15px;margin:0 0 10px}
main{display:grid;grid-template-columns:repeat(${columns},1fr);gap:10px}
figure{margin:0}img{width:100%;display:block}figcaption{padding:4px 2px;color:#ccc}
</style><h1>${title}</h1><main>${cells.join('')}</main>`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420 * columns + 28, height: 400 }, deviceScaleFactor: 1 });
await page.setContent(html);
await page.screenshot({ path: resolve(out), fullPage: true, type: 'png' });
await browser.close();
console.log(out);
