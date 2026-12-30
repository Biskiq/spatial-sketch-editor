/** The same roots by both tracers, compared one by one. */
import { NO_CASTER, DEPOSIT, DEPOSIT_WORDS, ROOT, ROOT_BITS, ROOT_STATE, ROOT_WORDS } from '$lib/render/g4/photon-records';
import type { PhotonRecords } from '$lib/render/g4/photon-records';
import type { ForwardBlock, ForwardBlockTracer } from '$lib/render/g4/forward-blocks';
import { traceForwardRoot, type ForwardRootTraceResult } from '$lib/render/g4/forward-transport';
import type { OrderedRootRange } from '$lib/render/g4/measure-types';
import { openForwardTracer } from '$lib/render/g4/ws6-caustic-continuation';
import { PATH_CYCLE } from '$lib/render/g4/path-budgets';
import { spectralBundlePower } from '$lib/render/g4/wavelength-lanes';
import { createGpuPhotonTracer } from '$lib/render/gpu-photons/photon-tracer';
import { GATHER_BATCHES, openGatherBlocks, type GatherBlock, type GatherCells, type GatherRequest, type GatherSetup } from '$lib/render/g4/gather-block';
import { gatherSheetsSteps, isGatheredSource } from '$lib/render/g4/receiver-gather';
import { reflectsBroadly } from '$lib/render/g4/reflected-gather';
import { createGpuGatherTracer } from '$lib/render/gpu-photons/gather-tracer';
import { drainSteps } from '$lib/render/optics/cooperative';
import { OpticalScene } from '$lib/render/optics/scene';
import { packScene } from '$lib/render/gpu-view/scene-pack';
import { type Box3, Matrix4, Vector3 } from 'three';
import { noteGridOf } from '$lib/render/gpu-photons/photon-pack';
import { decode } from '../gpu-parity/codec';
import { PANES } from './panes';
import { balancedRight, certified, retained } from './certify';
import { displayFollowed } from './display';
import { castBoth, castThroughPanes } from './patch-rays';
import type { PhotonProblem } from './problem';
import { samplePoints } from './sample-points';
import { gatherFallback, gatherFaulted, gatherReplaced } from './fallback';
import { gatherAfterFaults, gatherOwned, gatherRepaired } from './kept-gather';
import { manySheets } from './many-sheets';
import { pilotDecisions, pilotsCompared, pilotsKept } from './pilots';
import { gatheredMoments, residentCompared, residentLit, residentLitEdited, domainOfDimCells, residentRepaired } from './resident';

const BLOCK = 256;
const FIELDS = [
	['launch', 'launchPower'],
	['diffuse', 'diffuseTerminatedPower'],
	['absorbed', 'absorbedPower'],
	['escaped', 'escapedPower'],
	['intercepted', 'interceptedPower'],
	['omitted', 'omittedMassBound'],
	['residual', 'rouletteResidual'],
] as const;

/** What sets a root of the GPU apart from the CPU's, or `null`. */
function apart(cpu: ForwardRootTraceResult, records: PhotonRecords, index: number, tolerance: number): string | null {
	const at = index * ROOT_WORDS;
	const { roots, paths, deposits } = records;
	const sums = new Float32Array(roots.buffer, roots.byteOffset, roots.length);
	const floats = new Float32Array(deposits.buffer, deposits.byteOffset, deposits.length);
	const scale = Math.max(1e-30, cpu.exclusiveBreakdown.launchPower);
	for (const [mine, theirs] of FIELDS)
		if (!(Math.abs(sums[at + ROOT[mine]]! - cpu.exclusiveBreakdown[theirs]) <= tolerance * scale)) return mine;
	const caster = roots[at + ROOT.caster]!;
	if ((caster === NO_CASTER ? undefined : paths[caster]) !== cpu.firstCasterOccurrencePath) return 'caster';
	let sensor = 0;
	for (let i = 0; i < deposits.length / DEPOSIT_WORDS; i++) {
		const row = i * DEPOSIT_WORDS;
		if ((deposits[row + DEPOSIT.root]! & ((1 << ROOT_BITS) - 1)) !== index) continue;
		const lanes = deposits[row + DEPOSIT.node]! >>> 16;
		for (let j = 0; j < lanes; j++) sensor += floats[row + DEPOSIT.weights + j]!;
	}
	// The GPU writes down every landing; the CPU only those that a receiver keeps.
	const kept = (cpu.closedRoot?.deposits ?? []).reduce(
		(sum, { payload }) => sum + (payload.kind === 'spectral-bundle' ? spectralBundlePower(payload) : 0),
		0,
	);
	return kept > sensor * (1 + tolerance) + tolerance * scale ? 'deposits' : null;
}

async function worldOf(name: string) {
	const [text, bytes] = await Promise.all([
		fetch(`/photons/${name}.json`).then((r) => r.text()),
		fetch(`/photons/${name}.bin`).then((r) => r.arrayBuffer()),
	]);
	const { update, setup, edits } = decode(text, bytes) as PhotonProblem;
	return { ...(await openWorld(update, setup)), edits };
}

async function openWorld(update: PhotonProblem['update'], setup: PhotonProblem['setup']) {
	const scene = new OpticalScene();
	const installed = scene.install(update);
	if (installed.status !== 'installed') throw new Error(installed.reason);
	return { scene, update, setup, tracer: await openForwardTracer(scene, setup) };
}

/** Cells on whatever the World shows: every triangle, cut until its pieces are small. */
function cellsOf(scene: OpticalScene, most: number): GatherCells {
	const pieces: { corners: Vector3[]; material: string; path: string }[] = [];
	const { geometry, at, entries } = packScene(scene);
	const floats = new Float32Array(geometry.buffer);
	for (const { occurrence, material, first, count } of entries) {
		if (material.surface.kind !== 'opaque') continue;
		for (let slot = first; slot < first + count; slot++) {
			const from = 4 * at.triangles + 12 * slot;
			const queue = [[0, 4, 8].map((k) => new Vector3().fromArray(floats, from + k).applyMatrix4(occurrence.world))];
			while (queue.length) {
				const [a, b, c] = queue.pop() as [Vector3, Vector3, Vector3];
				const edges = [a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)];
				const longest = Math.max(...edges);
				if (longest > 0.6) {
					const [p, q, r] = longest === edges[0] ? [a, b, c] : longest === edges[1] ? [b, c, a] : [c, a, b];
					const middle = p!.clone().add(q!).multiplyScalar(0.5);
					queue.push([p!, middle, r!], [middle, q!, r!]);
				} else if (new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() > 1e-4)
					pieces.push({ corners: [a, b, c], material: material.drawableId ?? material.id, path: occurrence.record.path });
			}
		}
	}
	const step = Math.max(1, pieces.length / most);
	const kept = Array.from({ length: Math.min(most, pieces.length) }, (_, i) => pieces[Math.floor(i * step)]!);
	const materials = [...new Set(kept.map(({ material }) => material))];
	const occurrences = [...new Set(kept.map(({ path }) => path))];
	const areas = kept.map(({ corners: [a, b, c] }) => new Vector3().subVectors(b!, a!).cross(new Vector3().subVectors(c!, a!)).length() / 2);
	return {
		count: kept.length,
		names: Uint32Array.from(kept, (_, i) => Math.imul(i + 1, 0x9e3779b1)),
		starts: Uint32Array.from({ length: kept.length + 1 }, (_, i) => i),
		corners: Float64Array.from(kept.flatMap(({ corners }) => corners.flatMap((corner) => corner.toArray()))),
		areas: Float64Array.from(areas),
		frames: Float64Array.from(
			kept.flatMap(({ corners: [a, b, c] }, i) => [
				...new Vector3().subVectors(b!, a!).cross(new Vector3().subVectors(c!, a!)).normalize().toArray(),
				areas[i]!,
			]),
		),
		material: Int32Array.from(kept, ({ material }) => materials.indexOf(material)),
		materials,
		occurrence: Int32Array.from(kept, ({ path }) => occurrences.indexOf(path)),
		occurrences,
	};
}

/** Every sample that cells gather, by both, with the same draws. */
async function gathered(name: string, most: number) {
	const { scene, tracer, setup: { plan } } = await worldOf(name);
	const contexts = plan.sources.map(({ sourceId }) => tracer.transportOf(sourceId));
	const { shading, fog, weather, rectEmitters } = contexts[0]!;
	const sources = contexts.map(({ source }) => source).filter(isGatheredSource);
	const sheets = drainSteps(gatherSheetsSteps(scene));
	const setup: GatherSetup = {
		cells: cellsOf(scene, most),
		sources,
		sheetCount: sheets.byPath.size,
		air: { fog, weather, rectEmitters } as GatherSetup['air'],
		seed: 12345,
		receivers: shading,
		surfaces: shading,
	};
	const blocks = openGatherBlocks(scene, sheets, setup);
	const gpu = createGpuGatherTracer({});
	let tell = () => {};
	const session = gpu.gather({ scene, setup, onRoom: () => tell() });
	for (let i = 0; i < 1200 && !session.helpers().length && !gpu.status().refused; i++)
		await new Promise((resolve) => setTimeout(resolve, 50));
	const [helper] = session.helpers();
	if (!helper) return { refused: gpu.status().refused };
	const requests: GatherRequest[] = [];
	const broad = [...shading.values()].some(reflectsBroadly);
	for (const [source, { kind }] of sources.entries())
		for (const batch of kind === 'distant' && broad ? [null, 0, 1, 2, 3] : [null])
			for (let from = 0, size = batch === null ? 48 : 512; from < setup.cells.count; from += size)
				requests.push({ source, from, to: Math.min(setup.cells.count, from + size), samples: 2, batches: GATHER_BATCHES, batch, visit: 0 });
	const answers: (GatherBlock | null)[] = [];
	const started = performance.now();
	const waiting: Promise<void>[] = [];
	for (const [i, request] of requests.entries()) {
		while (helper.room <= 0) await new Promise<void>((resolve) => (tell = resolve));
		waiting.push(helper.gather(request).then((block) => void (answers[i] = block)));
	}
	await Promise.all(waiting);
	const gpuMs = performance.now() - started;
	session.end();
	let cpuMs = 0;
	const kinds: Record<string, { cells: number; apart: number; returned: number; samples: number; cpu: number; gpu: number; squares: number; moved: number; shown: number; glossy: { cpu: Float64Array; gpu: Float64Array }; examples: unknown[] }> = {};
	for (const [i, request] of requests.entries()) {
		const id = `${sources[request.source]!.sourceId}${request.batch === null ? '' : ' mirrored'}`;
		const sum = (kinds[id] ??= { cells: 0, apart: 0, returned: 0, samples: 0, cpu: 0, gpu: 0, squares: 0, moved: 0, shown: 0, glossy: { cpu: new Float64Array(40), gpu: new Float64Array(40) }, examples: [] });
		const mine = answers[i];
		if (!mine) {
			sum.returned++;
			continue;
		}
		const from = performance.now();
		const own = drainSteps(blocks.steps(request));
		cpuMs += performance.now() - from;
		sum.samples += own.cells.length;
		for (const [side, block] of [['cpu', own], ['gpu', mine]] as const)
			for (const [k, value] of gatheredMoments(block, setup, request).entries()) sum.glossy[side][k]! += value;
		for (let cell = 0; cell < request.to - request.from; cell++) {
			const area = setup.cells.frames[4 * (request.from + cell) + 3]!;
			// Of each batch, each cell, three values.
			const row = 3 * (request.to - request.from);
			const light = (block: GatherBlock) => {
				let total = 0;
				for (let from = 0; from < block.sums.length; from += row)
					for (let c = 0; c < 3; c++) total += block.sums[from + 3 * cell + c]!;
				return total * area;
			};
			const [a, b] = [light(own), light(mine)];
			sum.cells++;
			sum.cpu += a;
			sum.gpu += b;
			sum.squares += (a - b) ** 2;
			sum.moved += Math.abs(a - b);
			if (own.shown) sum.shown = Math.max(sum.shown, Math.abs(own.shown[3 * cell]! - mine.shown![3 * cell]!) - 1e-3 * Math.abs(own.shown[3 * cell]!) - (Math.abs(a - b) > 1e-3 * Math.abs(a) ? Infinity : 0));
			if (Math.abs(a - b) > 1e-3 * Math.max(Math.abs(a), Math.abs(b))) {
				sum.apart++;
				if (sum.examples.length < 8) {
					const count = (block: GatherBlock) => block.cells.filter((c) => c === request.from + cell).length;
					sum.examples.push([request.from + cell, a, b, count(own), count(mine)]);
				}
			}
		}
	}
	const glossyOff = ({ cpu, gpu }: { cpu: Float64Array; gpu: Float64Array }) => {
		const most = [Math.max(...cpu.slice(0, 3).map(Math.abs)), cpu[3]!];
		return cpu.reduce((worst, value, k) => Math.max(worst, most[k === 3 ? 1 : 0]! > 0 ? Math.abs(gpu[k]! - value) / most[k === 3 ? 1 : 0]! : Math.abs(gpu[k]!)), 0);
	};
	return {
		kinds: Object.fromEntries(Object.entries(kinds).map(([id, { glossy, ...sum }]) => [id, { ...sum, glossy: { power: glossy.cpu[3]!, off: glossyOff(glossy) } }])),
		gpuMs,
		cpuMs,
		cells: setup.cells.count,
		status: gpu.status(),
	};
}

/**
 * The adaptive gather takes other draws than the CPU, so the two are held to each other by their
 * spread: of each cell by its eight batches, and of all cells together.
 */
async function adapted(name: string, most: number, samples: number) {
	const { scene, tracer, setup: { plan } } = await worldOf(name);
	const contexts = plan.sources.map(({ sourceId }) => tracer.transportOf(sourceId));
	const { shading, fog, weather, rectEmitters } = contexts[0]!;
	const sources = contexts.map(({ source }) => source).filter(isGatheredSource);
	const sheets = drainSteps(gatherSheetsSteps(scene));
	const cells = cellsOf(scene, most);
	// Every cell held to a share of its own light, which is what a light that is not a sky's asks.
	const goals = new Float32Array(4 * cells.count);
	for (let i = 0; i < cells.count; i++) goals[4 * i + 3] = 0.03 * Math.sqrt(cells.frames[4 * i + 3]!);
	const setup: GatherSetup = { cells, sources, sheetCount: sheets.byPath.size, air: { fog, weather, rectEmitters } as GatherSetup['air'], seed: 12345, receivers: shading, surfaces: shading };
	const blocks = openGatherBlocks(scene, sheets, setup);
	const gpu = createGpuGatherTracer({});
	let tell = () => {};
	const session = gpu.gather({ scene, setup: { ...setup, goals }, onRoom: () => tell() });
	for (let i = 0; i < 1200 && !session.helpers().length && !gpu.status().refused; i++)
		await new Promise((resolve) => setTimeout(resolve, 50));
	const [helper] = session.helpers();
	if (!helper) return { refused: gpu.status().refused };
	const out: Record<string, { cells: number; far: number; cpu: number; gpu: number; se: number }> = {};
	for (const [source, { sourceId }] of sources.entries()) {
		const sum = (out[sourceId] = { cells: 0, far: 0, cpu: 0, gpu: 0, se: 0 });
		const totals = [new Float64Array(GATHER_BATCHES), new Float64Array(GATHER_BATCHES)];
		for (let from = 0; from < cells.count; from += 256) {
			const request: GatherRequest = { source, from, to: Math.min(cells.count, from + 256), samples, batches: GATHER_BATCHES, batch: null, visit: 0 };
			while (helper.room <= 0) await new Promise<void>((resolve) => (tell = resolve));
			const theirs = await helper.gather(request);
			if (!theirs) return { refused: 'returned' };
			const mine = drainSteps(blocks.steps(request));
			const row = 3 * (request.to - request.from);
			for (let cell = 0; cell < request.to - request.from; cell++) {
				const area = cells.frames[4 * (from + cell) + 3]!;
				const of = (block: GatherBlock, side: number) =>
					Array.from({ length: GATHER_BATCHES }, (_, b) => {
						let light = 0;
						for (let c = 0; c < 3; c++) light += block.sums[b * row + 3 * cell + c]!;
						totals[side]![b]! += (light * area) / samples;
						return light / samples;
					});
				const [a, b] = [of(mine, 0), of(theirs, 1)];
				const mean = (v: number[]) => v.reduce((x, y) => x + y, 0) / v.length;
				const [ma, mb] = [mean(a), mean(b)];
				const spread = (v: number[], m: number) => v.reduce((x, y) => x + (y - m) ** 2, 0) / (v.length * (v.length - 1));
				const se = Math.sqrt(spread(a, ma) + spread(b, mb));
				if (ma === 0 && mb === 0) continue;
				sum.cells++;
				sum.far += Number(Math.abs(ma - mb) > 5 * se + 1e-3 * Math.abs(ma));
			}
		}
		const mean = (v: Float64Array) => v.reduce((x, y) => x + y, 0) / v.length;
		const [ma, mb] = [mean(totals[0]!), mean(totals[1]!)];
		const spread = (v: Float64Array, m: number) => v.reduce((x, y) => x + (y - m) ** 2, 0) / (v.length * (v.length - 1));
		Object.assign(sum, { cpu: ma, gpu: mb, se: Math.sqrt(spread(totals[0]!, ma) + spread(totals[1]!, mb)) });
	}
	session.end();
	return { sources: out };
}

/** The records of these ranges by a tracer and a session of their own, `together` at a time. */
async function recordsOf(world: Awaited<ReturnType<typeof worldOf>>, ranges: readonly OrderedRootRange[], together: number, scene = world.scene) {
	const { tracer, setup } = world;
	const kept = new Map<string, PhotonRecords>();
	const watched: ForwardBlockTracer = {
		...tracer,
		recordedSteps(range, records) {
			kept.set(JSON.stringify(range), records);
			return tracer.recordedSteps(range, records);
		},
	};
	const gpu = createGpuPhotonTracer({});
	let tell = () => {};
	const contexts = setup.plan.sources.map(({ sourceId }) => tracer.transportOf(sourceId));
	const session = gpu.begin({ scene, tracer: watched, contexts, onRoom: () => tell() });
	let next = 0;
	await new Promise<void>((resolve, reject) => {
		let out = 0;
		tell = () => {
			const [helper] = session.helpers();
			if (!helper) return reject(new Error(gpu.status().refused ?? `no-helper: ${JSON.stringify(gpu.status())}`));
			while (next < ranges.length && out < together && helper.room > 0) {
				out++;
				void helper.trace(ranges[next++]!).then(() => {
					out--;
					if (kept.size === ranges.length) resolve();
					else tell();
				}, reject);
			}
		};
		tell();
	});
	session.end();
	return kept;
}

/**
 * The share of a light's power that whole cycles of paths send into the stack of panes. However they
 * are aimed, the sun's is the stack's shadow against the disc that starts them, known without a path.
 */
async function launched(name: string) {
	const world = await worldOf(name);
	const cycles = 4;
	const result = [];
	for (const { sourceId } of world.setup.plan.sources) {
		const ctx = world.tracer.transportOf(sourceId);
		const { source, aperture } = ctx;
		const ranges = Array.from({ length: (8 * cycles * PATH_CYCLE) / BLOCK }, (_, k) => ({
			sourceId,
			replicateId: `r${k % 8}`,
			firstOrdinal: BLOCK * (k >> 3),
			count: BLOCK,
		}));
		const records = await recordsOf(world, ranges, 64);
		const { count, pitch, thick, size } = PANES;
		// It leans by more than the gaps between the panes, so none of them is seen.
		const shadow = (cos: number) => size * (((count - 1) * pitch + thick) * cos + size * Math.sqrt(1 - cos * cos));
		const exact = source.kind === 'distant' ? shadow(source.cone.direction[1]) / (Math.PI * aperture.radius ** 2) : null;
		const sides = { gpu: [] as [number, number][], cpu: [] as [number, number][] };
		for (const range of ranges) {
			const { roots } = records.get(JSON.stringify(range))!;
			const floats = new Float32Array(roots.buffer, roots.byteOffset, roots.length);
			const binding = world.tracer.bindingOf(range);
			for (let i = 0; i < range.count; i++) {
				const at = i * ROOT_WORDS;
				const power = floats[at + ROOT.launch]!;
				sides.gpu.push([power, roots[at + ROOT.caster] === NO_CASTER ? 0 : power]);
				const root = traceForwardRoot(ctx, range.replicateId, range.firstOrdinal + i, binding);
				const own = root.exclusiveBreakdown.launchPower;
				sides.cpu.push([own, root.firstCasterOccurrencePath === undefined ? 0 : own]);
			}
		}
		const shareOf = (samples: readonly [number, number][]) => {
			const [all, into] = [0, 1].map((k) => samples.reduce((sum, sample) => sum + sample[k]!, 0)) as [number, number];
			const share = into / all;
			const spread = samples.reduce((sum, [a, b]) => sum + (b - share * a) ** 2, 0);
			return { share, error: Math.sqrt(spread) / all };
		};
		result.push({ sourceId, kind: source.kind, exact, roots: sides.gpu.length, gpu: shareOf(sides.gpu), cpu: shareOf(sides.cpu) });
	}
	return result;
}

/** One root as text: every bit of it, with names in place of the numbers a pack gave. */
function wordsOf({ roots, deposits, entries, paths, sourceTriangles }: PhotonRecords) {
	const rows = new Map<number, string[]>();
	for (let at = 0; at < deposits.length; at += DEPOSIT_WORDS) {
		const words: (number | string)[] = [...deposits.subarray(at, at + DEPOSIT_WORDS)];
		const root = deposits[at + DEPOSIT.root]! & ((1 << ROOT_BITS) - 1);
		words[DEPOSIT.root] = deposits[at + DEPOSIT.root]! >>> ROOT_BITS;
		const entry = deposits[at + DEPOSIT.entry]!;
		words[DEPOSIT.entry] = `${entries[entry & 0x7fffffff]!.path}:${entry >>> 31}`;
		words[DEPOSIT.slot] = sourceTriangles[deposits[at + DEPOSIT.slot]!]!;
		rows.set(root, [...(rows.get(root) ?? []), words.join()]);
	}
	return Array.from({ length: roots.length / ROOT_WORDS }, (_, i) => {
		const words: (number | string)[] = [...roots.subarray(i * ROOT_WORDS, (i + 1) * ROOT_WORDS)];
		const caster = roots[i * ROOT_WORDS + ROOT.caster]!;
		words[ROOT.caster] = caster === NO_CASTER ? '-' : paths[caster]!;
		return { root: words, rows: rows.get(i) ?? [] };
	});
}

/** Whether a path comes out the same, bit for bit, however it was asked for. */
async function replayed(name: string, blocks: number) {
	const world = await worldOf(name);
	const ranges = world.setup.plan.sources.flatMap(({ sourceId }) =>
		Array.from({ length: blocks }, (_, k) => ({ sourceId, replicateId: `r${k % 8}`, firstOrdinal: BLOCK * (k >> 3), count: BLOCK })),
	);
	const order = (step: number) => ranges.map((_, i) => ranges[(i * step + 5) % ranges.length]!);
	/** Objects that were not there, small and large, some in the empty middle of the World. */
	const added = [0.05, 0.4, 1.5].map((size, i) => withOneMore(world, size, 0.3 + 0.2 * i));
	const first = await recordsOf(world, ranges, 128);
	const again = {
		'another order, few at a time': await recordsOf(world, order(ranges.length % 7 ? 7 : 11), 3),
	};
	const result: Record<string, { roots: number; differ: Record<string, number>; examples: unknown[] }> = {};
	for (const [how, second] of Object.entries(again)) {
		const sum = (result[how] = { roots: 0, differ: {} as Record<string, number>, examples: [] as unknown[] });
		for (const range of ranges) {
			const [a, b] = [first, second].map((kept) => wordsOf(kept.get(JSON.stringify(range))!));
			for (const [i, mine] of a!.entries()) {
				sum.roots++;
				const theirs = b![i]!;
				const words = mine.root.flatMap((word, k) => (word === theirs.root[k] ? [] : [k]));
				if (!words.length && mine.rows.join() === theirs.rows.join()) continue;
				sum.differ[range.sourceId] = (sum.differ[range.sourceId] ?? 0) + 1;
				if (sum.examples.length < 6) sum.examples.push({ source: range.sourceId, ordinal: range.firstOrdinal + i, words, mine, theirs });
			}
		}
	}
	const aperture = world.tracer.transportOf(ranges[0]!.sourceId).aperture;
	const grid = noteGridOf(aperture.bounds.min, aperture.bounds.max);
	for (const { scene, path, box, size } of added) {
		const second = await recordsOf(world, ranges, 128, scene);
		const near = notesOf(grid, box);
		const sum = { roots: 0, named: 0, changed: 0, missed: 0, examples: [] as unknown[] };
		for (const range of ranges) {
			const [a, b] = [first, second].map((kept) => wordsOf(kept.get(JSON.stringify(range))!));
			for (const [i, mine] of a!.entries()) {
				sum.roots++;
				const theirs = b![i]!;
				// Taking the object away again has to find the path by the other note.
				const isNamed = ({ root }: typeof mine) => [0, 1].some((half) => (Number(root[ROOT.note + half]) & near[half]!) !== 0);
				const named = isNamed(mine) && isNamed(theirs);
				if (named) sum.named++;
				if (mine.root.join() === theirs.root.join() && mine.rows.join() === theirs.rows.join()) continue;
				sum.changed++;
				if (named) continue;
				sum.missed++;
				if (sum.examples.length < 6) sum.examples.push({ source: range.sourceId, ordinal: range.firstOrdinal + i, mine, theirs });
			}
		}
		result[`one more object of ${size} m`] = { ...sum, path } as never;
	}
	return result;
}

/** The World with a box that was not there, `at` this share of the way through it. */
function withOneMore({ update }: Awaited<ReturnType<typeof worldOf>>, size: number, at: number) {
	const before = new OpticalScene();
	before.install(update);
	const lo = [Infinity, Infinity, Infinity];
	const hi = [-Infinity, -Infinity, -Infinity];
	for (const { bounds } of before.occurrences.values())
		for (const c of [0, 1, 2]) {
			lo[c] = Math.min(lo[c]!, bounds.min.getComponent(c));
			hi[c] = Math.max(hi[c]!, bounds.max.getComponent(c));
		}
	// A mesh that the World has, scaled into the box: it sorts before all others and shifts every number.
	const donor = update.changed.find(({ path }) => {
		const { solid, materials } = before.occurrences.get(path)!;
		return !solid && materials.every((material) => material?.surface.kind === 'opaque');
	})!;
	const { min, max } = before.occurrences.get(donor.path)!.bounds;
	const matrix = new Matrix4().fromArray(donor.world);
	const middle = lo.map((v, c) => v + (hi[c]! - v) * at);
	const scale = size / Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
	matrix.premultiply(new Matrix4().makeTranslation(-(min.x + max.x) / 2, -(min.y + max.y) / 2, -(min.z + max.z) / 2));
	matrix.premultiply(new Matrix4().makeScale(scale, scale, scale));
	matrix.premultiply(new Matrix4().makeTranslation(middle[0]!, middle[1]!, middle[2]!));
	const path = '!one-more';
	const scene = new OpticalScene();
	const installed = scene.install({ ...update, changed: [...update.changed, { ...donor, path, identity: null, world: matrix.toArray() }] });
	if (installed.status !== 'installed') throw new Error(installed.reason);
	return { scene, path, size, box: scene.occurrences.get(path)!.bounds };
}

/** The cells of the note's grid that a box reaches, a little beyond its faces too. */
function notesOf({ from, scale, cells }: ReturnType<typeof noteGridOf>, { min, max }: Box3): [number, number] {
	const words: [number, number] = [0, 0];
	const range = ([0, 1, 2] as const).map((c) =>
		[min.getComponent(c) - 1e-4, max.getComponent(c) + 1e-4].map((v) => Math.min(cells[c]! - 1, Math.max(0, Math.floor((v - from[c]!) * scale[c]!)))),
	);
	for (let z = range[2]![0]!; z <= range[2]![1]!; z++)
		for (let y = range[1]![0]!; y <= range[1]![1]!; y++)
			for (let x = range[0]![0]!; x <= range[0]![1]!; x++) {
				const bit = x + cells[0]! * (y + cells[1]! * z);
				words[bit >> 5]! |= 1 << (bit & 31);
			}
	return words;
}

/** Blocks of these ranges, by whatever this tracer kept and what it traces again. */
async function blocksOf(gpu: ReturnType<typeof createGpuPhotonTracer>, { scene, tracer, setup }: Awaited<ReturnType<typeof openWorld>>, ranges: readonly OrderedRootRange[]) {
	const contexts = setup.plan.sources.map(({ sourceId }) => tracer.transportOf(sourceId));
	let tell = () => {};
	const session = gpu.begin({ scene, tracer, contexts, onRoom: () => tell() });
	const blocks: (ForwardBlock | null)[] = [];
	const waiting: Promise<void>[] = [];
	for (const [i, range] of ranges.entries()) {
		for (;;) {
			const [helper] = session.helpers();
			if (!helper) throw new Error(gpu.status().refused ?? 'no-helper');
			if (helper.room > 0) {
				waiting.push(helper.trace(range).then((block) => void (blocks[i] = block)));
				break;
			}
			await new Promise<void>((resolve) => (tell = resolve));
		}
	}
	await Promise.all(waiting);
	session.end();
	return blocks;
}

/** One edit after another: blocks repaired by a tracer that saw them all, and by one that saw none. */
async function repaired(name: string) {
	const world = await worldOf(name);
	const gpu = createGpuPhotonTracer({});
	const result = [];
	for (const { name: edit, update, setup } of [{ name: 'before', ...world }, ...world.edits]) {
		const state = await openWorld(update, setup);
		const ranges = setup.plan.sources.flatMap(({ sourceId, targetPerReplicate }) =>
			Array.from({ length: Math.min(4, Math.floor(targetPerReplicate / BLOCK)) * 8 }, (_, k) => ({ sourceId, replicateId: `r${k % 8}`, firstOrdinal: BLOCK * (k >> 3), count: BLOCK })),
		);
		const { asked, repaired: before } = gpu.status();
		const mine = await blocksOf(gpu, state, ranges);
		const after = gpu.status();
		const fresh = createGpuPhotonTracer({});
		const theirs = await blocksOf(fresh, state, ranges);
		const text = (block: ForwardBlock | null) => JSON.stringify(block, (_, value) => (ArrayBuffer.isView(value) ? Array.from(value as Uint32Array, String) : value));
		const apart = ranges.filter((_, i) => !mine[i]?.prepared.ok || text(mine[i]!) !== text(theirs[i]!));
		result.push({
			edit,
			roots: after.asked - asked,
			kept: after.repaired - before,
			returned: fresh.status().returned,
			blocks: ranges.length,
			apart: apart.length,
			example: apart[0] && Object.keys(mine[ranges.indexOf(apart[0])] ?? {}).filter((part) => {
				const i = ranges.indexOf(apart[0]!);
				const [a, b] = [mine[i], theirs[i]].map((block) => text({ part: (block as never)?.[part] } as never));
				return a !== b;
			}),
		});
	}
	return result;
}

Object.assign(window, {
	balancedRight,
	certified,
	retained,
	/** What the rays of the diffuse solve meet. */
	patchRays: async (name: string, rays: number) => {
		if (name === 'panes') return castThroughPanes(rays);
		if (name === 'dark-panes') return castThroughPanes(rays, 'dark');
		const { scene, setup } = await worldOf(name);
		return castBoth(scene, setup.job, rays);
	},
	displayFollowed: async (name: string, sites: number, components: boolean, edits?: number) => {
		const { update, setup } = await worldOf(name);
		return displayFollowed(update, setup.job, sites, components, edits);
	},
	launched,
	repaired,
	domainOfDimCells,
	async repairedResident(name: string, roots: number, shaken = false) {
		const world = await worldOf(name);
		const states = [{ name: 'before', update: world.update, setup: world.setup }, ...world.edits];
		const opened = [];
		for (const { name: edit, update, setup } of states) opened.push({ name: edit, ...(await openWorld(update, setup)) });
		return residentRepaired(opened, roots, shaken);
	},
	gathered,
	samplePoints,
	adapted,
	gatherRepaired: async (name: string, cells: number) => {
		const { update, tracer, setup } = await worldOf(name);
		return gatherRepaired(update, setup.plan.sources.map(({ sourceId }) => tracer.transportOf(sourceId)), (scene) => cellsOf(scene, cells));
	},
	gatherFallback,
	gatherFaulted,
	gatherReplaced,
	gatherOwned: async (name: string, cells: number) => {
		const { update, tracer, setup } = await worldOf(name);
		return gatherOwned(update, setup.plan.sources.map(({ sourceId }) => tracer.transportOf(sourceId)), (scene) => cellsOf(scene, cells));
	},
	gatherAfterFaults: async (name: string, cells: number) => {
		const { update, tracer, setup } = await worldOf(name);
		return gatherAfterFaults(update, setup.plan.sources.map(({ sourceId }) => tracer.transportOf(sourceId)), (scene) => cellsOf(scene, cells));
	},
	manySheets,
	lit: async (name: string, roots: number) => {
		const { scene, setup } = await worldOf(name);
		return residentLit(scene, setup, roots);
	},
	async litEdited(name: string, roots: number) {
		const world = await worldOf(name);
		const opened = [];
		for (const { name: edit, update, setup } of [{ name: 'before', update: world.update, setup: world.setup }, ...world.edits]) opened.push({ name: edit, ...(await openWorld(update, setup)) });
		return residentLitEdited(opened, roots);
	},
	pilotDecisions,
	async keptPilots(name: string) {
		const world = await worldOf(name);
		const states = [{ name: 'before', update: world.update, setup: world.setup }, ...world.edits];
		const opened = [];
		for (const { name: edit, update, setup } of states) opened.push({ name: edit, ...(await openWorld(update, setup)) });
		return pilotsKept(opened);
	},
	pilots: async (name: string, roots: number) => {
		const { scene, setup } = await worldOf(name);
		return pilotsCompared(scene, setup, roots);
	},
	resident: async (name: string, roots: number) => {
		const { scene, setup } = await worldOf(name);
		return residentCompared(scene, setup, roots);
	},
	replayed,
	compare: async (name: string, blocks: number) => {
		const { scene, tracer, setup } = await worldOf(name);
		const sourceIds = setup.plan.sources.map(({ sourceId }) => sourceId);
		const contexts = sourceIds.map(tracer.transportOf);
		const seen = new Map<string, PhotonRecords>();
		const nameOf = (range: OrderedRootRange) => JSON.stringify([range.sourceId, range.replicateId, range.firstOrdinal]);
		const watched: ForwardBlockTracer = {
			...tracer,
			recordedSteps(range, records) {
				seen.set(nameOf(range), records);
				return tracer.recordedSteps(range, records);
			},
		};
		const gpu = createGpuPhotonTracer({});
		let tell = () => {};
		const session = gpu.begin({ scene, tracer: watched, contexts, onRoom: () => tell() });
		for (let i = 0; i < 1200 && !session.helpers().length && !gpu.status().refused; i++)
			await new Promise((resolve) => setTimeout(resolve, 50));
		const [helper] = session.helpers();
		if (!helper) return { refused: gpu.status().refused };
		const ranges = sourceIds.flatMap((sourceId) =>
			Array.from({ length: blocks }, (_, k) => ({
				sourceId,
				replicateId: `r${k % 8}`,
				firstOrdinal: BLOCK * (k >> 3),
				count: BLOCK,
			})),
		);
		const answers = new Map<string, ForwardBlock | null>();
		const started = performance.now();
		await new Promise<void>((resolve) => {
			let next = 0;
			tell = () => {
				while (next < ranges.length && helper.room > 0) {
					const range = ranges[next++]!;
					void helper.trace(range).then((block) => {
						answers.set(nameOf(range), block);
						if (answers.size === ranges.length) resolve();
						else tell();
					});
				}
			};
			tell();
		});
		const gpuMs = performance.now() - started;
		const bySource: Record<string, unknown> = {};
		let cpuMs = 0;
		for (const ctx of contexts) {
			const { sourceId } = ctx.source;
			const reasons: Record<string, number> = {};
			const examples: unknown[] = [];
			let roots = 0;
			let returned = 0;
			let balance = 0;
			let launched = 0;
			const light = { cpu: 0, gpu: 0, apart: 0, squares: 0 };
			const leaves = new Map<string, number>();
			for (const range of ranges.filter((r) => r.sourceId === sourceId)) {
				const records = seen.get(nameOf(range));
				const block = answers.get(nameOf(range));
				if (!records || !block?.prepared.ok) {
					reasons['no-block'] = (reasons['no-block'] ?? 0) + 1;
					if (block && !block.prepared.ok) examples.push(block.prepared);
					continue;
				}
				const from = performance.now();
				const cpu = drainSteps(tracer.steps(range));
				cpuMs += performance.now() - from;
				if (!cpu.prepared.ok) throw new Error(JSON.stringify(cpu.prepared));
				const before = light.gpu - light.cpu;
				for (const [sign, side] of [[1, cpu], [-1, block]] as const) {
					if (!side.prepared.ok) continue;
					const { names, place, sums } = side.prepared.value.leaves;
					const width = sums.length / Math.max(1, place.length);
					for (let i = 0; i < place.length; i++) {
						const at = names[place[i]!]!;
						let value = 0;
						for (let c = 0; c < width; c++) value += sums[i * width + c]!;
						leaves.set(at, (leaves.get(at) ?? 0) + sign * value);
						light[sign === 1 ? 'cpu' : 'gpu'] += value;
					}
				}
				light.squares += (light.gpu - light.cpu - before) ** 2;
				const { exclusiveLedger, exclusiveBreakdown } = block.stats;
				balance += exclusiveLedger.balanceDifference;
				launched += exclusiveBreakdown.launchPower;
				const binding = tracer.bindingOf(range);
				for (let i = 0; i < range.count; i++) {
					roots++;
					if (!(records.roots[i * ROOT_WORDS + ROOT.state]! & ROOT_STATE.settled)) {
						returned++;
						continue;
					}
					const root = traceForwardRoot(ctx, range.replicateId, range.firstOrdinal + i, binding);
					const why = apart(root, records, i, 1e-3);
					if (!why) continue;
					reasons[why] = (reasons[why] ?? 0) + 1;
					if (examples.length < 6) {
						const at = i * ROOT_WORDS;
						const sums = new Float32Array(records.roots.buffer, records.roots.byteOffset, records.roots.length);
						examples.push({
							why,
							ordinal: range.firstOrdinal + i,
							replicate: range.replicateId,
							gpu: [...FIELDS.map(([key]) => sums[at + ROOT[key]]!), records.roots[at + ROOT.queries]],
							cpu: [...FIELDS.map(([, key]) => root.exclusiveBreakdown[key]), root.stats.queries],
						});
					}
				}
			}
			for (const value of leaves.values()) light.apart += Math.abs(value);
			bySource[sourceId] = { kind: ctx.source.kind, roots, returned, reasons, balance: balance / launched, light, examples };
		}
		session.end();
		return { bySource, gpuMs, cpuMs, status: gpu.status() };
	},
});
