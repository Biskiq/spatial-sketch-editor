#!/usr/bin/env node
/**
 * Free-form comparison sheet from image files (PNG or JPEG) with captions.
 *
 *   node compare.mjs <out.png> <columns> <title> <path>::<caption> [...]   (a cell of `-` is a gap)
 */
import { readFileSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { chromium } from '@playwright/test';

const [out, columnsArg, title, ...cells] = process.argv.slice(2);
const columns = Number(columnsArg);
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;padding:14px;background:#1b1b1b;color:#eee;font:12px/1.35 system-ui,sans-serif}
h1{font-size:15px;margin:0 0 10px}main{display:grid;grid-template-columns:repeat(${columns},1fr);gap:10px}
figure{margin:0}img{width:100%;display:block;aspect-ratio:16/9;object-fit:contain;background:#000}figcaption{padding:4px 2px;color:#ccc}
</style><h1>${title}</h1><main>${cells.map((cell) => {
	if (cell === '-') return '<figure></figure>';
	const [path, caption] = cell.split('::');
	const type = extname(path).toLowerCase() === '.png' ? 'png' : 'jpeg';
	return `<figure><img src="data:image/${type};base64,${readFileSync(path).toString('base64')}"><figcaption>${caption ?? ''}</figcaption></figure>`;
}).join('')}</main>`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420 * columns + 28, height: 400 }, deviceScaleFactor: 1 });
await page.setContent(html);
await page.screenshot({ path: resolve(out), fullPage: true, type: 'png' });
await browser.close();
console.log(out);
