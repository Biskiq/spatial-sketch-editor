// Records, once per solve of the mounted editor, what it was asked and what it answered:
//   input.json   the scene as captured, the surface responses and the admitted sources (sky grid included)
//   tiles.json   every base tile: where it lies and its light by source, technique and replicate
//   field.bin    every receiver cell: where it lies, its area and normal, its published light by source
//                (Float32 rows as field.json says; the cells of the other files are its leaves)
//   patches.json every D1 patch: where it lies, its direct light, its exitance and its caustic share
//   flux.json    the per-source flux the report states
//
//   ED=<checkout>/apps/editor OUT=<folder> [VARIANT=hall] [SALT=<text>] [TILES=0] [BUDGET='{"rootsPerReplicate":65536}']
//   [D1='{"seed":2}'] [ONLY=patches] node capture.mjs <tag>
//
// D1 puts other numbers in place of the diffuse exchange's defaults, for a diagnosis. ONLY=patches stops at patches.json.
//
// The hooks live in the served modules only; no source file is changed. SALT renews the estimation
// streams (photons, gather, planar) as in ../live-timeline/live-timeline.mjs, never the pilots.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const { ED: ed, OUT, VARIANT, SALT, BUDGET, D1, ONLY, TILES = '1', LIMIT = '400' } = process.env;
const [tag] = process.argv.slice(2);
if (!ed || !OUT || !tag) throw new Error('ED, OUT and a tag are needed.');
const dir = `${OUT}/${tag}`;
mkdirSync(dir, { recursive: true });
const git = (...args) => execFileSync('git', ['-C', ed, ...args]).toString().trim();
const req = createRequire(ed + '/package.json');
const { createServer } = await import(req.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js'));
const { chromium } = req('playwright');

const send = `const __sendReference = (name: string, body: unknown) => {
	const plain = (_: string, v: any) => ArrayBuffer.isView(v) ? Array.from(v as any) : v instanceof Map ? [...v] : v;
	return fetch(self.location.origin + '/__reference?' + name, { method: 'POST', body: JSON.stringify(body, plain) });
};`;
const taken = {};
const hooks = {
	name: 'reference-capture',
	enforce: 'pre',
	transform(code, id) {
		const put = (at, text) => {
			if (code.split(at).length !== 2) throw new Error(`${id} no longer has one "${at}".`);
			code = code.replace(at, () => text);
		};
		if (/g4\/ws6-caustic-continuation\.ts/.test(id)) {
			if (SALT) put("const pathStream = (stage: string) => `${job.designEpochTag ?? ''}:${stage}`;", `const pathStream = (stage: string) => \`\${job.designEpochTag ?? ''}:\${stage}\${stage.startsWith('pilot-') ? '' : ${JSON.stringify(':' + SALT)}}\`;`);
			put('const wantsTables = Boolean(', 'const wantsTables = Boolean(true ||');
			put(`if (observers.onTerminalReplicates)
				observers.onTerminalReplicates({`, `if (wantsTables)
				((own: any) => {
					const bindings = new Map(activePatchBindings.map((b) => [b.patchKey, b]));
					const leaves = new Map(activeMesh.cells.filter((c) => c.isLeaf).map((c) => [c.cellId, c]));
					const spots = new Float32Array(own.leafIds.length * 10);
					const paths: string[] = [], pathOf = new Map<string, number>(), pathAt: number[] = [];
					for (const [i, id] of own.leafIds.entries()) {
						const leaf = leaves.get(id)!;
						const binding = bindings.get(__leafPatchKeyOf(activeLeafPatchKeys, leaf) ?? '');
						if (!binding) { pathAt.push(-1); continue; }
						const cell = __prepareGatherCell(activeMesh, leaf, binding);
						const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
						for (const c of cell.corners) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, c[k]!); hi[k] = Math.max(hi[k]!, c[k]!); }
						spots.set([...cell.normal, leaf.coveredAreaM2, ...lo, ...hi], 10 * i);
						if (!pathOf.has(binding.path)) { pathOf.set(binding.path, paths.length); paths.push(binding.path); }
						pathAt.push(pathOf.get(binding.path)!);
					}
					(self as any).__referenceCells = { ids: own.leafIds, spots, paths, pathAt };
					if (!${TILES === '1'}) { void __sendReference('tiles', {}); void __sendReference('input', {}); return; }
					const tiles: any[] = [];
					const wanted = new Map<string, number>();
					for (const o of own.targets.objectives) {
						if (o.kind !== 'flux' || o.regionKind !== 'base-tile' || o.channel !== 0) continue;
						wanted.set(o.objectiveId.replace(/[^:]*$/, ''), tiles.length);
						const parts = o.leaves.map((i: number) => {
							const leaf = leaves.get(own.leafIds[i])!;
							const binding = bindings.get(__leafPatchKeyOf(activeLeafPatchKeys, leaf) ?? '');
							if (!binding) return null;
							const cell = __prepareGatherCell(activeMesh, leaf, binding);
							return { path: binding.path, normal: cell.normal, corners: cell.corners, area: leaf.coveredAreaM2 };
						}).filter(Boolean);
						const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], mid = [0, 0, 0];
						let area = 0;
						for (const p of parts) {
							for (const c of p.corners) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, c[k]); hi[k] = Math.max(hi[k]!, c[k]); }
							const n = p.corners.length || 1;
							for (const c of p.corners) for (let k = 0; k < 3; k++) mid[k]! += (c[k] * p.area) / n;
							area += p.area;
						}
						tiles.push({ id: o.objectiveId, path: parts[0]?.path ?? null, normal: parts[0]?.normal ?? null, lo, hi, mid: mid.map((v) => v / area), area });
					}
					const flux = own.targets.objectives.flatMap((o: any) => o.kind === 'flux' && o.regionKind === 'base-tile' ? [o.objectiveId] : []);
					const base = new Set(flux);
					void __sendReference('tiles', { ids: flux, tiles, sources: own.targets.sourceIds, techniques: own.techniques.map((t: any) => ({
						sourceId: t.sourceId, technique: t.technique, roots: t.roots,
						slots: t.slots.filter((s: any) => base.has(s.objectiveId)).map((s: any) => [s.objectiveId, s.values, s.scoredRootsPerReplicate?.reduce((a: number, b: number) => a + b, 0) ?? null]),
					})) });
					void __sendReference('input', { scene: (scene as any).whole(), shading: job.shading, reflectance: job.reflectance, sources: { ...job.sources, sky: null }, admitted, options: job.options });
				})({`);
			return `import { prepareGatherCell as __prepareGatherCell } from './receiver-gather';\nimport { leafPatchKeyOf as __leafPatchKeyOf } from './receiver-coverage';\n${send}\n${code}`;
		}
		if (/optics\/scene-host\.ts/.test(id)) {
			put('			letFieldGo(produced);\n		}\n	}\n	function installHanded', `			__sendField(produced.candidate.field);
			letFieldGo(produced);
		}
	}
	function __sendField(field: any) {
		const cells = (self as any).__referenceCells;
		const late = lateField(field);
		if (!cells || cells.sent) return;
		cells.sent = true;
		late?.hold();
		void (async () => {
			if (late && !(await late.fill())) throw new Error('The field could not be read.');
			const got = __packedFieldOf(field);
			if (!got.ok || got.packed.cellIds.length !== cells.ids.length || got.packed.cellIds.some((id: string, i: number) => id !== cells.ids[i])) throw new Error('The field is of other cells.');
			const { sources } = got.packed;
			const width = 11 + 3 * sources.length;
			const rows = new Float32Array(width * cells.ids.length);
			for (let i = 0; i < cells.ids.length; i++) {
				rows.set(cells.spots.subarray(10 * i, 10 * i + 10), width * i);
				rows[width * i + 10] = cells.pathAt[i];
				sources.forEach((s: any, k: number) => { for (let c = 0; c < 3; c++) rows[width * i + 11 + 3 * k + c] = s.gainFactor * s.values[3 * i + c]; });
			}
			late?.letGo();
			await fetch(self.location.origin + '/__reference?field.bin', { method: 'POST', body: rows });
			await __sendReference('field', { width, columns: ['nx', 'ny', 'nz', 'area', 'x0', 'y0', 'z0', 'x1', 'y1', 'z1', 'path', ...sources.flatMap((s: any) => ['R', 'G', 'B'].map((c) => s.sourceId + ' ' + c))], sources: sources.map((s: any) => s.sourceId), paths: cells.paths });
		})().catch((e) => __sendReference('field', { error: String(e) }));
	}
	function installHanded`);
			return `import { packedFieldOf as __packedFieldOf } from '../g4/packed-field';\n${send}\n${code}`;
		}
		if (/diffuse\/engine\.ts/.test(id)) {
			put('const solveLiveFailure =', `if (causticResolution?.inject) void __sendReference('patches', {
				patches: set.patches.map((p) => ({ key: p.key, path: p.path, side: p.side, material: p.material, area: p.area, mid: p.centroid, normal: p.normal, triangles: p.triangles })),
				rho, send, h0, exitance: solution.x, caustic: causticRhsVec, ordinary: ordinaryCacheNext?.x ?? null, status: solution.status,
			});
			const solveLiveFailure =`);
			if (D1) put('{ ...DEFAULT_OPTIONS, ...options }', `{ ...DEFAULT_OPTIONS, ...options, ...${JSON.stringify(JSON.parse(D1))} }`);
			return `${send}\n${code}`;
		}
	},
	configureServer: ({ middlewares }) =>
		void middlewares.use('/__reference', async (request, response) => {
			const name = request.url.split('?')[1];
			const parts = [];
			for await (const part of request) parts.push(part);
			const body = Buffer.concat(parts);
			if (body.length > 2) writeFileSync(`${dir}/${name.includes('.') ? name : name + '.json'}`, body);
			taken[name] = (taken[name] ?? 0) + 1;
			response.end();
		}),
};
const server = await createServer({
	plugins: [hooks], root: ed, configFile: ed + '/tests/e2e/g4-stage-6b/vite.config.ts',
	server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
await server.listen();
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'] });
try {
	const page = await browser.newPage({ viewport: { width: 1920, height: 600 } });
	page.on('pageerror', (e) => console.error(String(e).slice(0, 400)));
	page.on('console', (m) => m.type() === 'error' && console.error(m.text().slice(0, 600)));
	await page.goto(server.resolvedUrls.local[0] + 'tests/e2e/g4-stage-6b/mounted.html?backend=webgpu');
	await page.waitForFunction(() => window.g4Exhibition?.load, null, { timeout: 60000 });
	if (BUDGET) await page.evaluate((b) => (window.__biskiqCausticBudget = b), JSON.parse(BUDGET));
	await page.evaluate((options) => {
		window.g4Exhibition.setTurn('stage');
		return window.g4Exhibition.load({ revisionId: 'g4-stage-6b-1', ...options });
	}, VARIANT ? { variant: VARIANT } : {});
	await page.evaluate((name) => window.g4Exhibition.setNamedPose(name), VARIANT === 'hall' ? 'hall' : 'gallery');
	const until = Date.now() + 1000 * LIMIT;
	let report = null;
	while (Date.now() < until) {
		report = await page.evaluate(() => {
			const c = window.__biskiqWorldQualification?.stage?.snapshot()?.caustic;
			return c && { status: c.lastStatus, reason: c.lastReason, running: c.running, flux: c.lastReport?.variability?.perSource, variability: c.lastReport?.variability && { ...c.lastReport.variability, perSource: undefined }, groups: c.lastReport?.terminal?.groups, cells: c.lastReport?.cellSizeM, gathered: c.lastReport?.gathered, planar: c.lastReport?.planar, labels: c.lastReport?.labels };
		});
		if (ONLY === 'patches' && taken.patches) break;
		if (taken.tiles && taken.input && taken.patches && taken.field && report?.groups && !report.running) break;
		await page.waitForTimeout(300);
	}
	writeFileSync(`${dir}/flux.json`, JSON.stringify({ tag, variant: VARIANT ?? 'gallery', salt: SALT ?? null, budget: JSON.parse(BUDGET ?? 'null'), d1: JSON.parse(D1 ?? 'null'), head: git('rev-parse', 'HEAD'), changed: git('status', '--short', '--', 'src'), taken, report }, null, 1));
	console.log(JSON.stringify({ tag, taken, status: report?.status, reason: report?.reason, flux: report?.flux }));
	if (ONLY === 'patches' ? !taken.patches : !taken.tiles || !taken.input || !taken.patches || !taken.field) process.exitCode = 1;
} finally {
	await browser.close();
	await server.close();
}
