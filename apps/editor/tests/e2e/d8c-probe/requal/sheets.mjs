#!/usr/bin/env node
/**
 * Rebuild every committed sheet in evidence/requal/sheets/ from the capture archive.
 *
 *   node sheets.mjs <requal-evidence> <acquisition> <out-dir>
 *
 * Reads stage-b, stage-c and stage-p png/ + results.jsonl; the Poly Haven reference
 * render from <acquisition>/lantern_chandelier_01/reference/primary.png; and the
 * original PR #444 JPEGs from git (commit eb9d5f1a1, before they were removed).
 * Full-size PNG sheets go to <requal-evidence>/sheets/; the committed JPEGs
 * (1400 px wide) go to <out-dir>.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const [E, A, OUT] = process.argv.slice(2);
const HERE = dirname(fileURLToPath(import.meta.url));
const PNG = join(E, 'sheets');
mkdirSync(PNG, { recursive: true });
mkdirSync(OUT, { recursive: true });
const node = (script, args) => execFileSync(process.execPath, [join(HERE, script), ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
const jpeg = (name, quality = 70) =>
	sharp(join(PNG, `${name}.png`)).resize({ width: 1400 }).jpeg({ quality }).toFile(join(OUT, `${name}.jpg`));

// Stage C finalists: Salon On/Off, Gallery On/Off × close/room/range/under, then
// WebGL2 parity and two sky presets.
const C = join(E, 'stage-c');
const finalist = (tag, stop, title) => {
	const keys = [];
	for (const w of ['salon', 'gallery']) for (const st of ['on', 'off']) for (const v of ['close', 'room', 'range', 'under'])
		keys.push(st === 'on' ? `C-${tag}-base-x${stop}-${w}-${v}@webgpu` : `C-${tag}-base-off-${w}-${v}@webgpu`);
	keys.push(`C-${tag}-base-x${stop}-salon-close@webgl2`, `C-${tag}-base-x${stop}-gallery-close@webgl2`, `C-${tag}-sky-studio-x${stop}-salon-close@webgpu`, `C-${tag}-sky-moonlit-x${stop}-salon-close@webgpu`);
	node('sheet.mjs', [C, join(PNG, `c-${tag}.png`), '4', `${title} — rows: Salon On, Salon Off, Gallery On, Gallery Off (WebGPU; close/room/range/under); last row: WebGL2 Salon/Gallery close, studio & moonlit sky`, ...keys]);
};
finalist('hanging', '1', 'Hanging Industrial · stripped · point at bulb · π cd (x1) · 6 m');
finalist('lantern', '0.5', 'Lantern · alpha-routed glass · point at bulb · x0.5');
finalist('sconce', '1', 'Wall Sconce · stripped · spot 45° p0.5 at bulb, aimed down · x1');
finalist('modern', '1', 'Modern Ceiling · trans100r9 (frosted transmission) · point at bulb · x1');
node('sheet.mjs', [C, join(PNG, 'c-near.png'), '3', 'Self-occlusion diagnostic (point, shadow on): near 0.5 default | near 0.02 | near 0.02 + bulb/glass non-casting',
	...['C-near-sconce-pt-default-x0.5-salon-close', 'C-near-sconce-pt-0.02-x0.5-salon-close', 'C-near-sconce-pt-0.02-shadeonly-x0.5-salon-close',
		'C-near-sconce-pt-default-x0.5-salon-room', 'C-near-sconce-pt-0.02-x0.5-salon-room', 'C-near-sconce-pt-0.02-shadeonly-x0.5-salon-room',
		'C-near-hanging-default-x1-salon-room', 'C-near-hanging-0.02-x1-salon-room', 'C-near-hanging-0.02-shadeonly-x1-salon-room'].map((k) => `${k}@webgpu`)]);

// Stage P polarity.
const P = join(E, 'stage-p');
const pk = [];
for (const v of ['alpha', 'graph', 'alphainv']) pk.push(`P-${v}-x0.5-salon-close`, `P-${v}-off-salon-close`, `P-${v}-x0.5-gallery-close`, `P-${v}-x0.5-salon-under`);
node('sheet.mjs', [P, join(PNG, 'p-polarity.png'), '4', 'Lantern alpha polarity: alpha / graph / alphainv (rows); Salon x0.5, Salon Off, Gallery x0.5, under x0.5', ...pk.map((k) => `${k}@webgpu`)]);
node('compare.mjs', [join(PNG, 'p-reference.png'), '3', 'Lantern: Poly Haven reference vs graph derivative (Salon x0.5)',
	`${join(A, 'lantern_chandelier_01/reference/primary.png')}::Poly Haven reference render`,
	`${P}/png/P-graph-x0.5-salon-close__webgpu.png::graph, close`, `${P}/png/P-alpha-x0.5-salon-close__webgpu.png::alpha (Stage C), close`]);

// Comparisons against the original PR captures.
const PR = join(E, 'pr444-original');
mkdirSync(PR, { recursive: true });
for (const n of ['hanging-industrial-salon-webgpu-close-stripped-on-bulb-point', 'lantern-salon-webgpu-close-stripped-on', 'modern-ceiling-salon-webgpu-close-stripped-on', 'wall-sconce-salon-webgpu-close-stripped-on'])
	writeFileSync(join(PR, `${n}.jpg`), execFileSync('git', ['show', `eb9d5f1a1:apps/editor/tests/e2e/d8c-probe/evidence/${n}.jpg`], { cwd: HERE, maxBuffer: 1 << 26 }));
const c = (s) => `${C}/png/${s}__webgpu.png`;
const b = (s) => `${E}/stage-b/png/${s}__webgpu.png`;
node('compare.mjs', [join(PNG, 'pr-vs-requal.png'), '3', 'PR #444 capture (JPEG, HUD, centreline sconce, panel ceiling, unpainted) | requal unpainted control | requal painted primary — Salon close, WebGPU',
	`${PR}/hanging-industrial-salon-webgpu-close-stripped-on-bulb-point.jpg::PR: hanging, point at bulb (qualified)`, `${c('C-hanging-unpainted-x1-salon-close')}::requal: point at bulb x1, unpainted`, `${c('C-hanging-base-x1-salon-close')}::requal: point at bulb x1, painted`,
	`${PR}/lantern-salon-webgpu-close-stripped-on.jpg::PR: lantern stripped (rejected: 'metalness 1')`, `${c('C-lantern-unpainted-x0.5-salon-close')}::requal: alpha-routed glass x0.5, unpainted`, `${c('C-lantern-base-x0.5-salon-close')}::requal: alpha-routed glass x0.5, painted`,
	`${PR}/modern-ceiling-salon-webgpu-close-stripped-on.jpg::PR: modern stripped (rejected: opaque globe)`, `${c('C-modern-unpainted-x1-salon-close')}::requal: trans100r9 x1, unpainted`, `${c('C-modern-base-x1-salon-close')}::requal: trans100r9 x1, painted`,
	`${PR}/wall-sconce-salon-webgpu-close-stripped-on.jpg::PR: sconce point at bulb, centreline mount (rejected)`, `${c('C-sconce-unpainted-x1-salon-close')}::requal: wall-face mount, spot 45° p0.5 x1, unpainted`, `${c('C-sconce-base-x1-salon-close')}::requal: wall-face mount, spot 45° p0.5 x1, painted`]);
node('compare.mjs', [join(PNG, 'original-vs-corrected.png'), '4', 'Original (stripped, as supplied minus baked emission) vs bounded offline correction — painted Salon, close, WebGPU',
	`${b('B-lantern-stripped-pt-bulb-x1-close')}::lantern original x1: glass black (transmission × near-black diffuse)`, `${b('B-lantern-alpha-pt-bulb-x1-close')}::lantern alpha-routed x1`, `${b('B-lantern-stripped-off-close')}::lantern original Off`, `${b('B-lantern-alpha-off-close')}::lantern alpha-routed Off`,
	`${c('C-modernsrc-base-x1-salon-close')}::modern original x1: opaque grey globe`, `${b('B-modern-ceiling-trans50-pt-bulb-x1-close')}::modern trans50 x1: tinted see-through`, `${c('C-modern-base-x1-salon-close')}::modern trans100r9 x1: frosted`, `${c('C-modern-base-x1-gallery-close')}::modern trans100r9 x1, Gallery`]);

for (const n of ['c-hanging', 'c-lantern', 'c-sconce', 'c-modern', 'c-near', 'p-polarity', 'pr-vs-requal', 'original-vs-corrected']) await jpeg(n);
await jpeg('p-reference', 75);
console.log(OUT);
