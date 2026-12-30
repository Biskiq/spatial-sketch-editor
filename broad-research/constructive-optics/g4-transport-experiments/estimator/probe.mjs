// The mounted cold solve with what the shipped reports leave out. Nothing here changes production source:
// every hook is a transform of the modules that the driver in ../live-timeline serves.
//
//   ED=$PWD/apps/editor OUT=<folder> node probe.mjs <tag>
//
// TABLES=1   writes slots.json and slots.bin: of every goal its target, and of every source and stream (forward,
//            gather, planar) the mean and squared standard error over the eight replicates; and noise.json: the
//            squared field noise of each source and stream by itself, as shares of the squared field.
// STAMPS=1   writes stamps.json: GPU milliseconds of every compute pass by kernel. Not together with TABLES.
// EXPONENTS='{"sun":4,"*":3}'  roots of a source, 32768 x 2^e in all. Give BUDGET the largest per replicate.
// GATHER='{"sky":{"direct":32,"reflected":16}}'  samples of a source in each of the eight batches.
// RQMC=launch,bounce,sky,cell   owen-scrambled Sobol points instead of independent draws, of production only: where a
//            photon starts, its first four events, the direction to the sky with the place on the cell, and the same
//            for a distant light with its place on the disc of the sun. Every replicate is scrambled by itself.
//            RQMC=launch,broken gives all replicates one scramble: the control that has to understate its errors.
// BYPLACE='{"phi":0.15,"first":8,"most":4}'   (REJECTED half-split control: proven to induce positive cross-half
//            correlation and t_7 coverage collapse in audit_seams.py; requires LOOK=late or GOALS).
// IND_BYPLACE=1   independent-pilot adaptive gather: tiny independent chart-flux pilot (8 cells/chart x 1 sample,
//            visit=99, smooth sky/ground sources) + independent 8-batch local pilot (usual/8, disjoint RNG stream,
//            zero pilot draws in production) chooses ONE common power-of-two Owen-scrambled Sobol sample count for
//            all 8 production batches, pinning refined/peak cells (area < 0.005 m^2) to `usual` and keeping sun/moon
//            on local relative targets. Zero LOOK=late, zero GOALS cheat, zero Hall light-budget fallback.
// FIXEDMESH=1  decouples adaptive partition productionRoots (262144) from per-source BUDGET.rootsPerReplicate cap.
// FIX_RELIGHT=1  gain-only relight caps at committed roots and traces zero roots, reporting broken goals honestly.
// LOOK=late  no first look while the plan is counted out: receivers gather after the goals are known, not before.
// NOTED=16   slices of 16,384 roots of a replicate that repair keeps notes of; 4 is what ships.
// CLASS=glass|mirror|broad|sheet|<WGSL condition on `went`>   photons light only what they reach this way; the terms of
//            a class are in WAYS. Gathered and planar light stay. For the question which paths make the noise.
// Every other setting is the driver's own (SALT, BUDGET, LOAD, POSE, STEPS, QUICK, ...).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { instrument } from '../synthesis/stamps.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const { OUT, TABLES, STAMPS, EXPONENTS, GATHER, RQMC, RQMC_LEGACY_BUG, CLASS, BYPLACE, IND_BYPLACE, FIXEDMESH, FIX_RELIGHT, LOOK, GOALS, NOTED } = process.env;
if (BYPLACE && IND_BYPLACE) throw new Error('Choose either BYPLACE (rejected half-split control) or IND_BYPLACE.');
if (BYPLACE && LOOK !== 'late' && !GOALS) throw new Error('Cells cannot be asked what they need before their goals are known: LOOK=late or GOALS.');
const byPlace = BYPLACE ? { phi: 0.15, first: 8, most: 4, ...JSON.parse(BYPLACE) } : null;
const tag = process.argv[2];
if (!OUT || !tag) throw new Error('OUT and a tag are needed.');
if (TABLES && STAMPS) throw new Error('Tables add GPU work of their own: time without them.');
const dir = `${OUT}/${tag}`;
mkdirSync(dir, { recursive: true });

const replace = (code, at, text) => {
	if (code.split(at).length !== 2) throw new Error(`${code.split(at).length - 1} of: ${at}`);
	return code.replace(at, () => text);
};
/**
 * Bits of `went`: 1 glass solid, 2 smooth mirror, 4 broad mirror, 8 reflected by a sheet, 16 through a rough sheet.
 * Above them how often: bits 8-11 broad mirrors, 12-15 through a rough sheet, 16-19 reflected by a sheet.
 */
const WAYS = {
	glass: '(went & 1u) != 0u',
	mirror: '(went & 7u) == 2u',
	broad: '(went & 5u) == 4u',
	sheet: '(went & 7u) == 0u',
	// One broad reflection of light that met no sheet, that crossed one, or that met more of them; and two or more.
	open1: '(went & 3u) == 0u && (went >> 8u) == 1u',
	pane1: '(went & 3u) == 0u && (went >> 8u) == 0x11u',
	panes1: '(went & 3u) == 0u && ((went >> 8u) & 15u) == 1u && (went >> 12u) > 1u',
	broad2: '(went & 3u) == 0u && ((went >> 8u) & 15u) > 1u',
	through2: '(went & 7u) == 0u && (went >> 16u) == 0u',
	back: '(went & 7u) == 0u && (went >> 16u) > 0u',
};
if (CLASS && /launch|bounce/.test(RQMC ?? '')) throw new Error('CLASS and RQMC of photons mark paths alike.');
const qmc = new Set((RQMC ?? '').split(',').filter(Boolean));
/** Direction numbers of the first four dimensions (Joe and Kuo), highest bit first. */
const SOBOL = [[0, 0, []], [1, 0, [1]], [2, 1, [1, 3]], [3, 1, [1, 3, 1]]].map(([s, a, first]) => {
	if (!s) return Array.from({ length: 32 }, (_, i) => (1 << (31 - i)) >>> 0);
	const m = [...first];
	for (let i = s; i < 32; i++) {
		let v = BigInt(m[i - s]) ^ (BigInt(m[i - s]) << BigInt(s));
		for (let k = 1; k < s; k++) if ((a >> (s - 1 - k)) & 1) v ^= BigInt(m[i - k]) << BigInt(k);
		m.push(v);
	}
	return m.map((v, i) => Number((BigInt(v) << BigInt(31 - i)) & 0xffffffffn) >>> 0);
});
const SOBOL_WGSL = /* wgsl */ `
const QMC_MATRIX = array<u32, 128>(${SOBOL.flat().map((v) => v + 'u').join(', ')});
fn qmcScrambled(v: u32, seed: u32) -> u32 {
	var x = reverseBits(v) + seed;
	x ^= x * 0x6c50b47cu; x ^= x * 0xb82f1e52u; x ^= x * 0xc7afe638u; x ^= x * 0x8d22f6e6u;
	return reverseBits(x);
}
/** Component d of point index of the set that seed names: shuffled and scrambled as Owen does. */
fn qmcWord(index: u32, seed: u32, d: u32) -> u32 {
	var i = qmcScrambled(index, hashed(seed ^ 0x5bd1e995u));
	var x = 0u;
	for (var k = 0u; i != 0u; k++) { if ((i & 1u) != 0u) { x ^= QMC_MATRIX[32u * d + k]; } i >>= 1u; }
	return qmcScrambled(x, hashed(seed ^ hashed(d + 0x51ed270bu)));
}
`;
/** The entry of a table for a source, `*` standing for all others. */
const PICK = `((table: any, id: string) => table[id] ?? table['*'])`;
export const hooks = {
	name: 'estimator-probe',
	enforce: 'pre',
	configureServer: ({ middlewares }) =>
		void middlewares.use('/__probe', async (request, response) => {
			if (request.url === '/told') return response.end(readFileSync(GOALS));
			const parts = [];
			for await (const part of request) parts.push(part);
			writeFileSync(`${dir}/${request.url.slice(1)}`, Buffer.concat(parts));
			response.end();
		}),
	transform(code, id) {
		const file = id.split('?')[0];
		const given = code;
		const put = (at, text) => (code = replace(code, at, text));
		if (file.endsWith('/gpu-view/device.ts') && STAMPS)
			put(
				'return adapter.requestDevice({ requiredLimits: { maxBufferSize, maxStorageBufferBindingSize } });',
				`if (!adapter.features.has('timestamp-query')) throw Error('no timestamps');
	return (${instrument.toString()})(await adapter.requestDevice({ requiredFeatures: ['timestamp-query'], requiredLimits: { maxBufferSize, maxStorageBufferBindingSize } }));`,
			);
		// The top bit of the box tells the shader that a path is not a pilot's: pilots choose the mesh, and stay as they are.
		if (file.endsWith('/gpu-photons/photon-pack.ts') && CLASS)
			put('aim.box + 1,', "budget.stream.includes('pilot-') ? aim.box + 1 : ((aim.box + 1) | 0x80000000) >>> 0,");
		if (file.endsWith('/gpu-photons/photon-pack.ts') && (qmc.has('launch') || qmc.has('bounce'))) {
			// The seed and the place in it instead of their mixture: the shader mixes them, or takes a point.
			put('hashed(seed[0] ^ hashed(aim.index)),', "budget.stream.includes('pilot-') ? hashed(seed[0] ^ hashed(aim.index)) : seed[0],");
			put('hashed(seed[1] ^ hashed(aim.index + 0x9e3779b9)),', "budget.stream.includes('pilot-') ? hashed(seed[1] ^ hashed(aim.index + 0x9e3779b9)) : aim.index,");
			put('aim.box + 1,', "budget.stream.includes('pilot-') ? aim.box + 1 : ((aim.box + 1) | 0x80000000) >>> 0,");
			if (qmc.has('broken')) put('range.replicateId, target)', "budget.stream.includes('pilot-') ? range.replicateId : 'r0', target)");
		}
		if (file.endsWith('/gpu-photons/wgsl/launch.ts') && (qmc.has('launch') || qmc.has('bounce'))) {
			put('fn wordOf(dimension: u32, lane: u32) -> u32 {', `var<private> qmcOn: bool;
var<private> qmcSeed: u32;
var<private> qmcIndex: u32;
${SOBOL_WGSL}
fn qmcSet(dimension: u32) -> vec2u {
	// Launch: where and which way in one set of four, then the choices and the wavelength.
	if (dimension < 8u) { return ${qmc.has('launch') ? 'select(vec2u(1u, dimension & 3u), vec2u(0u, dimension), dimension < 4u)' : 'vec2u(99u, 0u)'}; }
	let step = (dimension - 8u) >> 3u;
	let slot = (dimension - 8u) & 7u;
	if (${qmc.has('bounce') ? 'step > 3u || slot == 7u' : 'true'}) { return vec2u(99u, 0u); }
	return vec2u(2u + 2u * step + (slot >> 2u), slot & 3u);
}
fn wordOf(dimension: u32, lane: u32) -> u32 {
	if (qmcOn && lane == 0u) {
		let own = qmcSet(dimension);
		if (own.x != 99u) { return qmcWord(qmcIndex, hashed(qmcSeed ^ hashed(own.x + 0x3c6ef372u)), own.y); }
	}`);
		}
		if (file.endsWith('/gpu-photons/wgsl/resident-photons.ts') && (qmc.has('launch') || qmc.has('bounce')))
			put('let ask = asked[u.askedFrom + root];\n\tdrawA = ask.x;\n\tdrawB = ask.y;', `var ask = asked[u.askedFrom + root];
	qmcOn = (ask.z >> 31u) == 1u;
	ask.z &= 0x7fffffffu;
	qmcSeed = ask.x;
	qmcIndex = ask.y;
	drawA = select(ask.x, hashed(ask.x ^ hashed(ask.y)), qmcOn);
	drawB = select(ask.y, hashed(hashed(ask.x + 0x632be5abu) ^ hashed(ask.y + 0x9e3779b9u)), qmcOn);`);
		if (file.endsWith('/gpu-photons/wgsl/resident-photons.ts') && CLASS) {
			put('fn meetOpaque(h: Hit, s: SurfacePoint) -> bool {', 'var<private> went: u32;\nvar<private> classed: bool;\nfn meetOpaque(h: Hit, s: SurfacePoint) -> bool {');
			put('gathering != G_REFLECTED && !ownedByPlanar;', `gathering != G_REFLECTED && !ownedByPlanar && (!classed || (${WAYS[CLASS] ?? CLASS}));`);
			put('residual += mirrored - next;\n', 'residual += mirrored - next;\n\t\t\t\t\twent = select(went | 2u, (went | 4u) + 0x100u, materialRow(m, 7u).z != 0.);\n');
			put('if (!filtered) { labels |= 1u << 30u; }', 'if (way.kind == S_BACK) { went = (went | 8u) + 0x10000u; } else if (rough) { went = (went | 16u) + 0x1000u; }\n\tif (!filtered) { labels |= 1u << 30u; }');
			put('let g = Glass(select(outer / inner', 'went |= 1u;\n\tlet g = Glass(select(outer / inner');
			put('let ask = asked[u.askedFrom + root];\n\tdrawA', 'var ask = asked[u.askedFrom + root];\n\tclassed = (ask.z >> 31u) == 1u;\n\task.z &= 0x7fffffffu;\n\tdrawA');
			put('launchPower = 0.;', 'launchPower = 0.;\n\twent = 0u;');
		}
		if (file.endsWith('/gpu-photons/wgsl/gather.ts') && (qmc.has('sky') || qmc.has('cell'))) {
			// One set of four for each sample: two for the place on the cell, two for the way to the light.
			put('var<private> streamState: vec4u;', `${SOBOL_WGSL}
var<private> qmcPoint: vec4f;
var<private> qmcCone: bool;
var<private> streamState: vec4u;`);
			put('gatherAtPoint(p, of_.x);\n\t\t\t\t\t\tflushDrawEvidence();', `qmcCone = ${qmc.has('cell')};
						gatherAtPoint(p, of_.x);
						qmcCone = false;
						flushDrawEvidence();`);
			put('const LATTICE = vec4f(${laws.lattice.join(\', \')});\n\t\t\t\tlet s0', `let qmcSeed = nextWord();
				const LATTICE = vec4f(\${laws.lattice.join(', ')});
				let s0`);
			put('let spread = fract(shift + f32(k) * LATTICE);\n\t\t\t\t\tlet p = pointOnStratified(header, count, k, what.y, spread.xy);\n\t\t\t\t\theroWord = word + k * (0xffffffffu / what.y + 1u);\n\t\t\t\t\tif (!sky) {', `var spread = fract(shift + f32(k) * LATTICE);
					let takes = select(${qmc.has('cell')}, ${qmc.has('sky')}, sky);
					if (takes) { for (var d = 0u; d < 4u; d++) { spread[d] = unit(qmcWord(k, qmcSeed, d)); } }
					qmcPoint = spread;
					var p: Start;
					if (takes) {
						${RQMC_LEGACY_BUG ? `let whole = spread.x * f32(count);
						p = pointOn(header, count, spread.x, fract(whole), spread.y);` : `let firstTri = bitcast<u32>(header.w);
						let totalTriA = launch[firstTri + 3u * (count - 1u)].w;
						let wantTri = spread.x * totalTriA;
						var ti = 0u;
						var prevTriA = 0.;
						while (ti + 1u < count && wantTri >= launch[firstTri + 3u * ti].w) {
							prevTriA = launch[firstTri + 3u * ti].w;
							ti++;
						}
						let currTriA = launch[firstTri + 3u * ti].w;
						let u1Tri = clamp((wantTri - prevTriA) / max(1e-30, currTriA - prevTriA), 0., 0.99999994);
						let rowTri = firstTri + 3u * ti;
						let rTri = sqrt(u1Tri);
						let atTri = (1. - rTri) * launch[rowTri].xyz + rTri * (1. - spread.y) * launch[rowTri + 1u].xyz + rTri * spread.y * launch[rowTri + 2u].xyz;
						p = Start(atTri, header.xyz, ANON, 0u);`}
					} else { p = pointOnStratified(header, count, k, what.y, spread.xy); }
					heroWord = word + k * (0xffffffffu / what.y + 1u);
					if (!sky) {`);
			put('if (b.w == 0.) {\n\t\tlet u1 = next();\n\t\tlet u2 = next();', 'if (b.w == 0.) {\n\t\tvar u1 = next();\n\t\tvar u2 = next();\n\t\tif (qmcCone) { u1 = qmcPoint.z; u2 = qmcPoint.w; }');
		}
		if (file.endsWith('/gpu-photons/wgsl/gather.ts') && IND_BYPLACE) {
			const kernel = code.indexOf('/** Single-writer direct gather: one thread');
			const from = code.indexOf(qmc.has('sky') || qmc.has('cell') ? 'let qmcSeed' : 'const LATTICE', code.indexOf('fn gatherDirectReduced(', kernel));
			const to = code.indexOf('flushDrawEvidence();\n\t\t\t\t}\n', from) + 'flushDrawEvidence();\n\t\t\t\t}\n'.length;
			const drawsBody = code.slice(from, to).replaceAll('what.y', 'n').replaceAll('of_.x', 'source');
			code = code.slice(0, kernel) + `/** Draws n samples of the light of a source that a cell sees. */
var<private> indUsual: u32;
var<private> indPilot: u32;
var<private> indCell: u32;
var<private> indSource: u32;
var<private> indSky: bool;
var<private> indCount: u32;
var<private> indHeader: vec4f;
var<private> indSavedState: vec4u;
fn drawDirectInd(header: vec4f, count: u32, n: u32, source: u32, sky: bool) {
				${drawsBody}}
` + code.slice(kernel, from) + `indUsual = what.y;
				indCell = cell;
				indSource = of_.x;
				indSky = sky;
				indCount = count;
				indHeader = header;
				indSavedState = streamState;
				// Refined/peak cells (area < 0.005 m^2) or tiny usual (<=4) stay at full usual samples.
				indPilot = select(0u, max(1u, what.y / 8u), what.y >= 8u && reduceArea >= 0.005 && cellMeta.z != 0u);
				if (indPilot > 0u) {
					// Disjoint independent pilot stream (never enters production accumulators!).
					streamState = streamState ^ vec4u(0x9e3779b9u, 0x85ebca6bu, 0xc2b2ae35u, 0x27d4eb2fu);
					for (var pi = 0u; pi < 4u; pi++) { nextWord(); }
					drawDirectInd(header, count, indPilot, of_.x, sky);
				}
` + code.slice(to);
			put('\t// Uniform workgroup coalescing:', `	// Independent 8-batch pilot decides ONE common power-of-two sample count for ALL 8 production batches.
	let indActive = inBounds && !lost && bitcast<i32>(asked[2u * item].w) >= 0 && indCount > 0u;
	let indCanAdapt = indActive && indPilot > 0u;
	wgGatherCell[lid.x] = select(NONE, cell, indCanAdapt);
	wgGatherBatch[lid.x] = batchStream;
	workgroupBarrier();
	let eightInd = lid.x & ~7u;
	var indWhole8 = indCanAdapt;
	for (var b = 0u; b < 8u && indWhole8; b++) {
		indWhole8 = wgGatherCell[eightInd + b] == cell && wgGatherBatch[eightInd + b] == wgGatherBatch[eightInd] + b;
	}
	var indNeed = 0.;
	for (var c = 0u; c < 3u; c++) {
		wgGatherF32[lid.x] = select(0., accSum[c] / f32(max(indPilot, 1u)), indWhole8);
		workgroupBarrier();
		if (indWhole8) {
			let goalRowIdx = numbers(u.spare1 + cell).z;
			let goal = select(vec4f(0., 0., 0., 0.03 * sqrt(reduceArea)), bitcast<vec4f>(numbers(goalRowIdx)), goalRowIdx != 0u);
			var m = 0.;
			for (var b = 0u; b < 8u; b++) { m += wgGatherF32[eightInd + b]; }
			m /= 8.;
			var ss = 0.;
			for (var b = 0u; b < 8u; b++) { let d = wgGatherF32[eightInd + b] - m; ss += d * d; }
			if (ss > 0.) {
				let s2 = ss / 7.;
				let allowed = select(goal.w * m, max(goal[c], goal.w * m), indSky);
				if (allowed > 1e-18) {
					indNeed = max(indNeed, s2 * f32(indPilot) / 8. * reduceArea / (0.10 * allowed * allowed));
				} else {
					indNeed = f32(indUsual);
				}
			}
		}
		workgroupBarrier();
	}
	// Reset ALL accumulators so ZERO pilot draws enter the production estimate!
	if (indActive) {
		accSum = vec3f(0.);
		accLitMax = 0.;
		accLitCount = 0u;
		accShown = vec3f(0.);
		accUMom = vec4f(0.);
		for (var k = 0u; k < 36u; k++) { accUBands[k] = 0.; }
		drawTotalSize = 0.;
		for (var s = 0u; s < \${laws.trackedSheets}u; s++) {
			drawSheetSize[s] = 0.;
			sheetPos[s] = 0u;
			sheetTot[s] = 0.;
			sheetMax[s] = 0.;
		}
		streamState = indSavedState;
		var allProd = indUsual;
		if (indWhole8) {
			allProd = max(2u, indUsual / 8u);
			while (f32(allProd) < indNeed && allProd < indUsual) { allProd *= 2u; }
		}
		drawDirectInd(indHeader, indCount, allProd, indSource, indSky);
		itemDirect = !lost;
		if (allProd != indUsual) {
			let thin = f32(indUsual) / f32(allProd);
			accSum *= thin; accShown *= thin; accUMom *= thin; accLitMax *= thin;
			for (var k = 0u; k < 36u; k++) { accUBands[k] *= thin; }
			for (var s = 0u; s < \${laws.trackedSheets}u; s++) { sheetTot[s] *= thin; sheetMax[s] *= thin; }
		}
	}

	// Uniform workgroup coalescing:`);
		}
		if (file.endsWith('/gpu-photons/gather-tracer.ts') && IND_BYPLACE) {
			put('const cellMetaRow = rows.add(Math.max(1, cells.count));', `const cellMetaRow = rows.add(Math.max(1, cells.count));
		const goalsOfCells = (setup as any).__indCellGoals as Float32Array | undefined;
		const goalRow = goalsOfCells?.length === 4 * cells.count ? rows.add(cells.count) : 0;
		if (goalRow) for (let i = 0; i < cells.count; i++) rows.floats(goalRow + i, goalsOfCells!.subarray(4 * i, 4 * i + 4));`);
			put('[metaRow, 0, 0], 1);', '[metaRow, goalRow ? goalRow + i : 0, 0], 1);');
		}
		if (file.endsWith('/g4/gathered-light.ts') && IND_BYPLACE) {
			put('const blocks = openGatherBlocks(scene, input.sheets, setup);', `const blocks = openGatherBlocks(scene, input.sheets, setup);
	if (input.sources.length > 0 && leaves.length > 0) {
		const byChart = new Map<string, number[]>();
		const chartArea = new Map<string, number>();
		for (let i = 0; i < leaves.length; i++) {
			const leaf = leaves[i]!;
			const ck = leaf.chartKey;
			let arr = byChart.get(ck);
			if (!arr) { arr = []; byChart.set(ck, arr); }
			arr.push(i);
			chartArea.set(ck, (chartArea.get(ck) ?? 0) + leaf.coveredAreaM2);
		}
		const chartFlux = new Map<string, [number, number, number]>();
		for (const [ck, idxs] of byChart) {
			const K = Math.min(8, idxs.length);
			const fAcc: [number, number, number] = [0, 0, 0];
			const step = idxs.length / K;
			for (let k = 0; k < K; k++) {
				const cellIdx = idxs[Math.floor((k + 0.5) * step)]!;
				for (let sIdx = 0; sIdx < input.sources.length; sIdx++) {
					if (input.sources[sIdx]!.kind !== 'sky') continue;
					const gen = blocks.steps({ source: sIdx, from: cellIdx, to: cellIdx + 1, samples: 1, batches: 1, batch: null, visit: 99 });
					let res = gen.next();
					while (!res.done) res = gen.next();
					const blk = res.value;
					fAcc[0] += Math.abs(blk.sums[0]!);
					fAcc[1] += Math.abs(blk.sums[1]!);
					fAcc[2] += Math.abs(blk.sums[2]!);
				}
			}
			const aC = chartArea.get(ck)!;
			const scale = 0.5 * aC / K;
			chartFlux.set(ck, [fAcc[0] * scale, fAcc[1] * scale, fAcc[2] * scale]);
		}
		const goals = new Float32Array(4 * leaves.length);
		for (let i = 0; i < leaves.length; i++) {
			const leaf = leaves[i]!;
			const ck = leaf.chartKey;
			const aC = chartArea.get(ck)!;
			const fC = chartFlux.get(ck)!;
			const sPatch = Math.sqrt(Math.min(aC, 0.25));
			const sChart = Math.sqrt(aC);
			const at = 4 * i;
			for (let c = 0; c < 3; c++) {
				goals[at + c] = Math.min(0.01 * fC[c]! / sPatch, 0.03 * fC[c]! / sChart);
			}
			goals[at + 3] = 0.03 * Math.sqrt(leaf.coveredAreaM2);
		}
		(setup as any).__indCellGoals = goals;
	}`);
		}
		if (file.endsWith('/gpu-photons/wgsl/gather.ts') && byPlace) {
			const kernel = code.indexOf('/** Single-writer direct gather: one thread');
			const from = code.indexOf(qmc.has('sky') || qmc.has('cell') ? 'let qmcSeed' : 'const LATTICE', code.indexOf('fn gatherDirectReduced(', kernel));
			const to = code.indexOf('flushDrawEvidence();\n\t\t\t\t}\n', from) + 'flushDrawEvidence();\n\t\t\t\t}\n'.length;
			const draws = code.slice(from, to).replaceAll('what.y', 'n').replaceAll('of_.x', 'source');
			code = code.slice(0, kernel) + `/** Draws n samples of the light of a source that a cell sees. */
var<private> draws: u32;
var<private> usual: u32;
fn drawDirect(header: vec4f, count: u32, n: u32, source: u32, sky: bool) {
				${draws}}
` + code.slice(kernel, from) + `usual = what.y;
				draws = max(1u, what.y / ${byPlace.first}u);
				if (cellMeta.z == 0u) { draws = what.y; }
				draws = min(draws, what.y);
				drawDirect(header, count, draws, of_.x, sky);
` + code.slice(to);
			put('\t// Uniform workgroup coalescing:', `	// What the other four batches of a cell say of its light tells how many more it gets.
	wgGatherCell[lid.x] = select(NONE, cell, itemDirect && draws > 0u && draws < usual);
	wgGatherBatch[lid.x] = batchStream;
	workgroupBarrier();
	let eight = lid.x & ~7u;
	var asks = itemDirect && draws > 0u && draws < usual;
	let whole = asks;
	for (var b = 0u; b < 8u && asks; b++) { asks = wgGatherCell[eight + b] == cell && wgGatherBatch[eight + b] == wgGatherBatch[eight] + b; }
	let others = eight + (4u - (lid.x & 4u));
	var need = 0.;
	for (var c = 0u; c < 3u; c++) {
		wgGatherF32[lid.x] = select(0., accSum[c] / f32(max(draws, 1u)), whole);
		workgroupBarrier();
		if (asks) {
			let goal = bitcast<vec4f>(numbers(numbers(u.spare1 + cell).z));
			let v = vec4f(wgGatherF32[others], wgGatherF32[others + 1u], wgGatherF32[others + 2u], wgGatherF32[others + 3u]);
			let m = (v.x + v.y + v.z + v.w) / 4.;
			let off = v - m;
			let allowed = max(goal[c], goal.w * m);
			need = max(need, dot(off, off) / 3. * f32(draws) / 8. * reduceArea / (${byPlace.phi} * allowed * allowed));
		}
		workgroupBarrier();
	}
	if (whole) {
		var all = usual;
		if (asks) { all = draws; while (f32(all) < need && all < ${byPlace.most}u * usual) { all *= 2u; } }
		if (all > draws) {
			let source = asked[2u * item + 1u].x;
			let header = launch[u.cells + cell];
			let count = (bitcast<u32>(launch[u.cells + cell + 1u].w) - bitcast<u32>(header.w)) / \${GATHER_ROWS.triangle}u;
			drawDirect(header, count, all - draws, source, launch[source + 1u].w != 0.);
			itemDirect = !lost;
		}
		let thin = f32(usual) / f32(all);
		accSum *= thin; accShown *= thin; accUMom *= thin; accLitMax *= thin;
		for (var k = 0u; k < 36u; k++) { accUBands[k] *= thin; }
		for (var s = 0u; s < \${laws.trackedSheets}u; s++) { sheetTot[s] *= thin; sheetMax[s] *= thin; }
	}

	// Uniform workgroup coalescing:`);
		}
		if (file.endsWith('/gpu-photons/gather-tracer.ts') && byPlace) {
			put('const cellMetaRow = rows.add(Math.max(1, cells.count));', `const cellMetaRow = rows.add(Math.max(1, cells.count));
		const goalsOfCells = (globalThis as any).__cellGoals as Float32Array | undefined;
		const goalRow = goalsOfCells?.length === 4 * cells.count ? rows.add(cells.count) : 0;
		if (goalRow) for (let i = 0; i < cells.count; i++) rows.floats(goalRow + i, goalsOfCells!.subarray(4 * i, 4 * i + 4));`);
			put('[metaRow, 0, 0], 1);', '[metaRow, goalRow ? goalRow + i : 0, 0], 1);');
		}
		if (file.endsWith('/gpu-photons/resident-photons.ts') && NOTED) put('const NOTED_SLICES = 4;', `const NOTED_SLICES = ${Number(NOTED)};`);
		if (file.endsWith('/g4/ws6-caustic-continuation.ts') && FIXEDMESH)
			put('productionRoots: budget.replicates * budget.rootsPerReplicate,', 'productionRoots: 262144,');
		if (file.endsWith('/g4/ws6-caustic-continuation.ts') && FIX_RELIGHT)
			put(`const redesign =
				!retainedTargets ||
				!design?.terminalEvidence ||
				(regained?.short.length ?? 0) > 0 ||
				(admittedIds.some((id, i) => retainedRoots[i]! < ceilingOf(id)) &&
					ws6ObjectivesBrokenByGains(retainedTargets, rootsOf!, relightGains!).length > 0);`,
				`const redesign = !retainedTargets || !design?.terminalEvidence;`);
		if (file.endsWith('/g4/ws6-caustic-continuation.ts') && LOOK === 'late')
			put('observers.beginLook &&\n\t\t\t\t\tobservers.paths &&', 'false &&');
		if (file.endsWith('/g4/ws6-caustic-continuation.ts') && byPlace)
			put('// Every sample is asked for at once: helpers gather while this worker traces photons.', `{
					// Of every cell the least of target over root area of its goals, by channel, and of the relative one.
					const opened = kind === 'continuation' && plan?.terminalTargets ? await openTargets(plan.terminalTargets) : null;
					const ids = gatheredLight.cellIds;
					const sorted = ids.map((_, i) => i).sort((a, b) => (ids[a]! < ids[b]! ? -1 : 1));
					const areaOf = new Map(activeMesh.cells.map((leaf: any) => [leaf.cellId, leaf.coveredAreaM2]));
					const goals = new Float32Array(4 * ids.length).fill(1e30);
					for (const goal of opened?.objectives ?? []) {
						const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);
						const target = Math.max(goal.fraction * sum(goal.scaleBySource), goal.floorFraction * sum(goal.floorBySource));
						if (!(target > 0)) continue;
						const areas = goal.leaves.map((k) => areaOf.get(ids[sorted[k]!]!)!);
						const whole = sum(areas);
						goal.leaves.forEach((k, n) => {
							const at = 4 * sorted[k]!;
							// A peak is the density of one cell, so its target is already one of light by area.
							const own = goal.kind === 'peak' ? target * Math.sqrt(areas[n]!) : target / Math.sqrt(whole);
							goals[at + goal.channel] = Math.min(goals[at + goal.channel]!, own);
							goals[at + 3] = Math.min(goals[at + 3]!, goal.fraction * Math.sqrt(goal.kind === 'peak' ? areas[n]! : whole));
						});
					}
					if (opened) void fetch(self.location.origin + '/__probe/goals.bin', { method: 'POST', body: new Blob([goals]) });
					const told = !opened && kind === 'continuation' && ${Boolean(GOALS)} ? new Float32Array(await (await fetch(self.location.origin + '/__probe/told')).arrayBuffer()) : null;
					if (told && told.length !== goals.length) throw new Error('goals of another mesh');
					(globalThis as any).__cellGoals = opened ? goals : (told ?? undefined);
				}
				// Every sample is asked for at once: helpers gather while this worker traces photons.`);
		if (file.endsWith('/g4/gathered-light.ts') && GATHER) {
			put('const directSamples =', 'const usual =');
			put(
				'const reflectedSamples = options?.reflectedSamples ?? samples;',
				`const own = samples > 1 ? ${PICK}(${GATHER}, entry.source.sourceId) : null;
				const directSamples: number = own?.direct ?? usual;
				const reflectedSamples: number = own?.reflected ?? options?.reflectedSamples ?? samples;`,
			);
		}
		if (file.endsWith('/gpu-photons/resident-light.ts') && TABLES) {
			// The noise of each source and stream alone: contrasts of its own instead of one sum for all.
			put('const contrasts = new Map<PackedGpuNeumannOperator, GpuBuffer>();', 'const contrasts = new Map<any, any>(); let partName = "";');
			put('let into = contrasts.get(operator);', 'let into = contrasts.get(partName)?.[1];');
			put('contrasts.set(operator, into);', 'contrasts.set(partName, [operator, into]);');
			put('if (noise && !(await spread(fieldOperator, photons)))', 'partName = source.sourceId + "|forward"; if (noise && !(await spread(fieldOperator, photons)))');
			put('for (const part of parts) {\n\t\t\t\t\t\t\traise(', 'for (const part of parts) {\n\t\t\t\t\t\t\tpartName = source.sourceId + (part === direct ? "|direct" : "|reflected");\n\t\t\t\t\t\t\traise(');
			put('for (const [c, part] of lanesOf.entries()) {', 'for (const [c, part] of lanesOf.entries()) {\n\t\t\t\t\t\t\tpartName = source.sourceId + "|planar";');
			put('for (const [operator, light] of contrasts) {', 'const each: Record<string, number> = {};\n\t\t\t\t\tfor (const [name, [operator, light]] of contrasts) {');
			put('sum += squares.reduce((a, b) => a + b, 0);', 'each[name] = squares.reduce((a, b) => a + b, 0); sum += each[name];');
			put('relative = Math.sqrt(\n', `{
						const field = signal.reduce((a, b) => a + b, 0) * replicates * (replicates - 1);
						for (const name in each) each[name] /= field;
						void fetch(self.location.origin + '/__probe/noise.json', { method: 'POST', body: JSON.stringify({ cells, parts: each }) });
					}
					relative = Math.sqrt(\n`);
		}
		if (file.endsWith('/g4/ws6-caustic-continuation.ts')) {
			if (EXPONENTS) put('const exponent = Math.min(', `const exponent = ${PICK}(${EXPONENTS}, source.sourceId) ?? Math.min(`);
			if (TABLES) {
				put('const wantsTables = Boolean(', 'const wantsTables = Boolean(true ||');
				put(
					'if (observers.onTerminalReplicates)\n\t\t\t\tobservers.onTerminalReplicates({',
					'if (wantsTables)\n\t\t\t\t((own: any) => ((globalThis as any).__probe = own))({',
				);
				// Of each source and goal, the fewest roots of a replicate on any cell the source lit (-1 where
				// it lit none) and whether the pilots saw it light the goal: what a support rule judges.
				// Only where the solve judges support at all.
				if (code.includes('const judgeSupport =')) put(
					'const judgeSupport = (sourceId: string, drawn: readonly number[] | undefined) =>',
					`const captureSupport = (sourceId: string, drawn: readonly number[] | undefined) => {
					const roots = slotRootsOf(sourceId, drawn), source = targets.sourceIds.indexOf(sourceId);
					const out: number[] = [];
					let at = 0;
					for (const goal of targets.objectives) {
						let fewest = -1;
						for (const end = at + (goal.kind === 'peak' ? goal.leaves.length : 1); at < end; at++) {
							if (!roots) continue;
							let low = Infinity, high = 0;
							for (let r = 0; r < replicates; r++) { const n = roots(at, r); low = Math.min(low, n); high = Math.max(high, n); }
							if (high) fewest = fewest < 0 ? low : Math.min(fewest, low);
						}
						out.push(fewest, (goal.varianceBySource?.[source] ?? 0) > 0 ? 1 : 0);
					}
					((globalThis as any).__support ??= {})[sourceId] = { out, counted: !!roots, elsewhere: !!planarFields?.has(sourceId) };
				}, judgeSupport = (sourceId: string, drawn: readonly number[] | undefined) =>
					(captureSupport(sourceId, drawn), judged(sourceId, drawn)),
				judged = (sourceId: string, drawn: readonly number[] | undefined) =>`,
				);
				put(
					'observers.onTerminalInventory?.(terminalInventory);',
					`{
					const own = (globalThis as any).__probe;
					const { targets, techniques } = own;
					const streams = techniques.map(({ sourceId, technique, roots }: any) => ({ sourceId, technique, roots }));
					const slots = techniques[0].slots.length;
					const table = new Float32Array(2 * slots * streams.length);
					techniques.forEach((stream: any, k: number) => stream.slots.forEach(({ values }: any, i: number) => {
						const n = values.length, mean = values.reduce((a: number, b: number) => a + b, 0) / n;
						table[2 * (k * slots + i)] = mean;
						table[2 * (k * slots + i) + 1] = values.reduce((a: number, b: number) => a + (b - mean) ** 2, 0) / (n * (n - 1));
					}));
					const status = new Map(terminalInventory.rows.map((row: any) => [row.objectiveId, row]));
					const goals = targets.objectives.map((goal: any, i: number) => {
						const row: any = status.get(goal.objectiveId);
						const gathered = (own.gatheredBySource ?? []).reduce((a: number, s: number[]) => a + (s[i] ?? 0), 0);
						const target = Math.max(goal.fraction * (goal.scaleBySource.reduce((a: number, b: number) => a + b, 0) + gathered), goal.floorFraction * goal.floorBySource.reduce((a: number, b: number) => a + b, 0));
						return [goal.objectiveId, goal.kind + ':' + goal.regionKind, goal.kind === 'peak' ? goal.leaves.length : 1, target, row?.status ?? null, row?.se ?? null];
					});
					const post = (name: string, body: any) => void fetch(self.location.origin + '/__probe/' + name, { method: 'POST', body });
					post('slots.bin', new Blob([table]));
					post('support.json', JSON.stringify((globalThis as any).__support ?? {}));
					post('slots.json', JSON.stringify({ streams, slots, goals }));
				}`,
				);
			}
		}
		return code === given ? undefined : code;
	},
};
/** GPU milliseconds of every pass, by when it was told. */
export const stamps = [];
globalThis.estimatorProbe = { hooks, stamps };

const runner = resolve(here, '../live-timeline/live-timeline.mjs');
let driver = readFileSync(runner, 'utf8');
driver = replace(driver, 'const plugins = [arm, counted,', 'const plugins = [globalThis.estimatorProbe.hooks, arm, counted,');
driver = replace(
	driver,
	"page.on('crash',",
	"page.on('console', (m) => m.text().startsWith('G4Stamp ') && globalThis.estimatorProbe.stamps.push([at(), JSON.parse(m.text().slice(8))]));\n\tpage.on('crash',",
);
driver = driver.replaceAll('new URL(import.meta.url)', `new URL(${JSON.stringify(pathToFileURL(runner).href)})`);
driver = driver.replaceAll('./timeline-clocks.mjs', resolve(here, '../live-timeline/timeline-clocks.mjs'));
driver = driver.replace(/new URL\('([^']*timeline-clocks\.mjs)', import\.meta\.url\)/g, "new URL('file://$1')");
writeFileSync(`${dir}/driver.mjs`, driver);
await import(pathToFileURL(`${dir}/driver.mjs`).href);
if (STAMPS) writeFileSync(`${dir}/stamps.json`, JSON.stringify(stamps));
