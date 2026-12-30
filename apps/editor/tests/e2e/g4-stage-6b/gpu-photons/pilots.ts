/** The pilots that the GPU traces and adds up, against the same rows and the same roots on the CPU. */
import { groupsOf } from '$lib/render/gpu-view/folding';
import { traceForwardRoot, validateForwardProducerBinding } from '$lib/render/g4/forward-transport';
import { evenPathBudget, pathAim } from '$lib/render/g4/path-budgets';
import type { ForwardTracerSetup } from '$lib/render/g4/ws6-caustic-continuation';
import {
	WS6_ADAPTIVE_FLOOR_M,
	ws6AdaptivePartitionSteps,
	ws6PilotSpreadSteps,
	ws6ValidationRegionsSteps,
	type Ws6MeshSteps,
	type Ws6PilotSpread,
	type Ws6PilotStream,
	type Ws6ReceiverObservation,
} from '$lib/render/g4/ws6-adaptive-mesh';
import { partitionMomentsSteps, type SplitMoments } from '$lib/render/g4/ws6-partition-choice';
import { collectWs6PilotObservations, relocateWs6PilotStream, Ws6CasterTally } from '$lib/render/g4/ws6-pilots';
import { fixedWs6DisplayFootprintSteps } from '$lib/render/g4/ws6-adaptive-mesh';
import { pilotsProve, pilotsUncertain } from '$lib/render/g4/resident-pilots';
import { applyWs6SparseScreen } from '$lib/render/g4/ws6-allocation';
import { pilotTallyWords, readPilotTally } from '$lib/render/gpu-photons/pilot-evidence';
import { createGpuPilotSums } from '$lib/render/gpu-photons/pilot-sums';
import { PILOT_ROW_WORDS, PILOT_SUM_PROGRAM, PILOT_SUM_UNIFORM_WORDS } from '$lib/render/gpu-photons/wgsl/pilot-sums';
import { MAP_READ, openDevice, USAGE } from '$lib/render/gpu-view/device';
import { refineReceiverMesh } from '$lib/render/g4/receiver-coverage';
import { createSliceClock, drainSteps } from '$lib/render/optics/cooperative';
import type { OpticalScene } from '$lib/render/optics/scene';
import { askedOf } from './resident';

const WORDS = 12;
const REPLICATES = 8;
const LUMA = [0.2126, 0.7152, 0.0722] as const;

/** The largest difference beside the largest value of its kind. */
class Off {
	#most = 0;
	#off = 0;
	add(mine: number, theirs: number) {
		this.#most = Math.max(this.#most, Math.abs(theirs));
		this.#off = Math.max(this.#off, Math.abs(mine - theirs));
	}
	get share() {
		return this.#most ? this.#off / this.#most : this.#off;
	}
}

function drainMeshSteps<T>(steps: Ws6MeshSteps<T>): T {
	let step = steps.next();
	while (!step.done) {
		const call = step.value;
		step = steps.next(call && refineReceiverMesh(call.mesh, call.requests, call.options));
	}
	return step.value;
}

type Root = { readonly caster: number; readonly replicate: number; readonly rows: readonly number[] };

/** Runs the shipped kernel over rows that a test made up. */
async function tallied(roots: readonly Root[], casters: number): Promise<Uint32Array> {
	const device = (await openDevice())!;
	const count = roots.reduce((sum, { rows }) => sum + rows.length, 0);
	const words = new Uint32Array(PILOT_ROW_WORDS * count);
	const floats = new Float32Array(words.buffer);
	let at = 0;
	for (const { caster, replicate, rows } of roots)
		for (const [place, score] of rows.entries()) {
			words.set([0, replicate, (place | (rows.length << 8) | (caster << 16)) >>> 0, 0], at);
			floats.set([0, 0, score], at + 4);
			floats.set([score, 0, 0, score * score], at + 8);
			at += PILOT_ROW_WORDS;
		}
	const bytes = 4 * pilotTallyWords(casters, REPLICATES, 1);
	const buffer = (size: number, usage: number) => device.createBuffer({ size, usage });
	const rows = buffer(words.byteLength, USAGE.storage | USAGE.to);
	const sums = buffer(bytes, USAGE.storage | USAGE.from | USAGE.to);
	const back = buffer(bytes, USAGE.read | USAGE.to);
	device.queue.writeBuffer(rows, 0, words);
	const pipeline = await device.createComputePipelineAsync({
		layout: 'auto',
		compute: { module: device.createShaderModule({ code: PILOT_SUM_PROGRAM }), entryPoint: 'tally' },
	});
	const encoder = device.createCommandEncoder();
	for (const adding of [0, 1]) {
		const uniforms = buffer(4 * PILOT_SUM_UNIFORM_WORDS, USAGE.uniform | USAGE.to);
		device.queue.writeBuffer(uniforms, 0, Uint32Array.of(count, 1, 0, 1, REPLICATES, casters, 0, 0, 0, 0, 1, adding));
		const pass = encoder.beginComputePass();
		pass.setPipeline(pipeline);
		pass.setBindGroup(
			0,
			device.createBindGroup({
				layout: pipeline.getBindGroupLayout(0),
				entries: [uniforms, rows, sums].map((own, i) => ({ binding: [0, 1, 3][i], resource: { buffer: own } })),
			}),
		);
		pass.dispatchWorkgroups(...groupsOf(count, device));
		pass.end();
	}
	encoder.copyBufferToBuffer(sums, 0, back, 0, bytes);
	device.queue.submit([encoder.finish()]);
	await back.mapAsync(MAP_READ, 0, bytes);
	return new Uint32Array(back.getMappedRange(0, bytes)).slice();
}

/** What each caster of made-up pilots is found to be, by the GPU and by the rule of the CPU. */
export async function pilotDecisions() {
	const even = (n: number, value: number) => Array.from({ length: n }, () => value);
	const cases: { readonly name: string; readonly lights: readonly number[] }[] = [
		{ name: 'one of 2^-21 over 63 of 2^-25', lights: [2 ** -21, ...even(63, 2 ** -25)] },
		{ name: '64 alike, dim', lights: even(64, 2 ** -60) },
		{ name: '63 alike', lights: even(63, 2 ** -10) },
		{ name: '64, one a hair brighter', lights: [...even(63, 1), 1.001] },
		{ name: '65, just short of an ESS of 64', lights: [...even(64, 1), 0.0000001] },
		{ name: '3,000 with one that holds a little over 1 %', lights: [30.4, ...even(2999, 1)] },
		{ name: '800, one of them 1 % of its replicate', lights: Array.from({ length: 800 }, (_, i) => (i === 0 ? 99 / 99 : 1)) },
		{ name: '64 over 12 decades', lights: Array.from({ length: 64 }, (_, i) => 10 ** (-12 * (i / 63))) },
		{ name: 'a glare beside them all', lights: [2 ** 30] },
	];
	const roots: Root[] = cases.flatMap(({ lights }, caster) =>
		lights.map((light, i) => ({
			caster,
			replicate: i % REPLICATES,
			// Some land in parts, as a root through glass does.
			rows: i % 3 ? [light] : [light / 2, light / 4, light / 4],
		})),
	);
	const paths = cases.map(({ name }) => name);
	const orders = [0, 1, 2, 3].map((seed) => {
		if (seed === 0) return roots;
		const own = [...roots];
		if (seed === 1) return own.reverse();
		let state = seed;
		for (let i = own.length - 1; i > 0; i--) {
			state = (Math.imul(state, 1103515245) + 12345) >>> 0;
			const j = state % (i + 1);
			[own[i], own[j]] = [own[j]!, own[i]!];
		}
		return own;
	});
	const read: Uint32Array[] = [];
	for (const order of orders) read.push(await tallied(order, cases.length));
	const { casters } = readPilotTally({ words: read[0]!, light: 0, paths, replicates: REPLICATES, aims: 1 });
	return {
		sameInEveryOrder: read.every((words) => words.every((word, i) => word === read[0]![i])),
		cases: cases.map(({ name, lights }) => {
			const cpu = new Ws6CasterTally();
			const lists = Array.from({ length: REPLICATES }, () => [] as number[]);
			for (const [i, light] of lights.entries()) {
				cpu.add(name, light);
				lists[i % REPLICATES]!.push(light);
			}
			const own = casters.get(name)!;
			const sums = own.reduce((all, { absoluteTotal }) => all + absoluteTotal, 0);
			const squares = own.reduce((all, { absoluteSquares }) => all + absoluteSquares, 0);
			const uncertain = pilotsUncertain(own);
			return {
				name,
				ess: [cpu.evidence()[name]!.ess, sums ** 2 / squares],
				uncertain,
				// What is uncertain is asked of the rows, which are what the CPU has.
				agrees:
					uncertain ||
					(cpu.proves([name]) === pilotsProve(own) &&
						applyWs6SparseScreen(lists).sparse === applyWs6SparseScreen(own).sparse),
			};
		}),
	};
}

export async function pilotsCompared(scene: OpticalScene, setup: ForwardTracerSetup, roots: number) {
	const asked = await askedOf(scene, setup);
	const { contexts, mesh, leafPatchKeys } = asked;
	const cycle = Math.max(...contexts.map((ctx) => ctx.pathBudget?.cycle ?? 0));
	let rows = new Uint32Array();
	let leafIds: readonly string[] = [];
	const gpu = createGpuPilotSums({
		onRows(all, ids) {
			rows = all.slice();
			leafIds = ids;
		},
	});
	const session = gpu.pilots({ ...asked, scene }, REPLICATES);
	const started = performance.now();
	const tallies = await session.trace({
		transports: contexts,
		rootsPerReplicate: cycle,
		clock: createSliceClock(),
		stopped: () => false,
	});
	const tracedMs = performance.now() - started;
	if (!tallies) return { refused: gpu.status().refused ?? 'trace' };

	const floats = new Float32Array(rows.buffer);
	const lights = contexts.map(({ source }) => source.sourceId);
	const perHalf = (REPLICATES * cycle) / 2;
	const streams = lights.map((sourceId) => ({
		sourceId,
		roots: perHalf,
		a: [] as Ws6ReceiverObservation[],
		b: [] as Ws6ReceiverObservation[],
	}));
	const areaOf = new Map(mesh.cells.map((cell) => [cell.cellId, cell.coveredAreaM2]));
	const scores = lights.map(() => new Map<string, { score: number; caster: number; replicate: number }>());
	const noise = lights.map(() => new Map<number, number>());
	for (let at = 0; at < rows.length; at += WORDS) {
		const [leaf, replicate, named, light] = rows.subarray(at, at + 4) as unknown as [number, number, number, number];
		const rgb = [...floats.subarray(at + 8, at + 11)];
		const weight = floats[at + 6]!;
		const rootId = String(at / WORDS - (named & 0xff));
		streams[light]![replicate % 2 ? 'b' : 'a'].push({
			cellId: leafIds[leaf]!,
			pointChart: [floats[at + 4]!, floats[at + 5]!],
			weight,
			lumaWeight: LUMA.reduce((sum, part, c) => sum + part * rgb[c]!, 0),
			channelWeights: rgb,
			rootId,
		});
		const root = scores[light]!.get(rootId) ?? { score: 0, caster: named >>> 16, replicate };
		scores[light]!.set(rootId, { ...root, score: root.score + weight });
		const aim = rows[at + 7]!;
		const own = rgb.reduce((sum, value) => sum + value * value, 0) / Math.max(1e-12, areaOf.get(leafIds[leaf]!)!);
		noise[light]!.set(aim, (noise[light]!.get(aim) ?? 0) + own);
	}

	/** The adders, against the same rows in double precision. */
	const worst: Record<string, number> = {};
	const missing: string[] = [];
	for (const [light, { casters }] of tallies.entries())
		for (const [path, own] of casters) {
			const exact = await session.exactly(lights[light]!, path);
			const off = new Off();
			for (const [r, { positiveRoots, absoluteTotal, absoluteSquares }] of own.entries()) {
				if (positiveRoots !== exact![r]!.positiveRoots) missing.push(`${path} roots of r${r}`);
				if (!positiveRoots) continue;
				off.add(absoluteTotal / exact![r]!.absoluteTotal, 1);
				off.add(absoluteSquares / exact![r]!.absoluteSquares, 1);
			}
			worst['casters by replicate'] = Math.max(worst['casters by replicate'] ?? 0, off.share);
		}
	const tallyOff = { light: new Off(), squares: new Off(), noise: new Off(), roots: 0 };
	for (const [light, { aims, casters }] of tallies.entries()) {
		const all = [...scores[light]!.values()];
		const mine = { positive: 0, total: 0, squares: 0 };
		for (const own of casters.values())
			for (const { positiveRoots, absoluteTotal, absoluteSquares } of own) {
				mine.positive += positiveRoots;
				mine.total += absoluteTotal;
				mine.squares += absoluteSquares;
			}
		const met = all.filter(({ caster }) => caster !== 0xffff);
		if (mine.positive !== met.length) missing.push(`${lights[light]} roots ${mine.positive} of ${met.length}`);
		const off = [new Off(), new Off()];
		off[0]!.add(mine.total, met.reduce((sum, { score }) => sum + score, 0));
		off[1]!.add(mine.squares, met.reduce((sum, { score }) => sum + score * score, 0));
		tallyOff.light.add(1 + off[0]!.share, 1);
		tallyOff.squares.add(1 + off[1]!.share, 1);
		for (const [aim, own] of aims.entries()) {
			const theirs = noise[light]!.get(aim) ?? 0;
			tallyOff.noise.add(theirs ? own.noise / theirs : 1 + own.noise, 1);
			tallyOff.roots += own.roots;
		}
	}
	worst['tally light'] = tallyOff.light.share;
	worst['tally squares'] = tallyOff.squares.share;
	worst['aim noise'] = tallyOff.noise.share;

	const cellsFrom = performance.now();
	const cells = await session.cells(WS6_ADAPTIVE_FLOOR_M);
	const cellsMs = performance.now() - cellsFrom;
	if (!cells) return { refused: gpu.status().refused ?? 'cells' };
	const cellLight = new Off();
	const byLeaf = new Float64Array(leafIds.length * REPLICATES);
	for (let at = 0; at < rows.length; at += WORDS)
		byLeaf[rows[at + 1]! * leafIds.length + rows[at]!]! += floats[at + 6]!;
	byLeaf.forEach((theirs, i) => cellLight.add(cells.light[i]!, theirs));
	worst['cell light'] = cellLight.share;
	const theirs = drainSteps(partitionMomentsSteps({ mesh, streams, floorM: WS6_ADAPTIVE_FLOOR_M }));
	const sums = new Off();
	const squares = new Off();
	let nodes = 0;
	const walk = (mine: SplitMoments | null | undefined, other: SplitMoments | null | undefined) => {
		if (!mine || !other) {
			if (mine || other) missing.push(`node ${(mine ?? other)!.cellId} only ${mine ? 'GPU' : 'CPU'}`);
			return;
		}
		nodes++;
		if (mine.sources.length !== other.sources.length) missing.push(`lights of ${mine.cellId}`);
		else
			for (const [i, own] of mine.sources.entries())
				for (let k = 0; k < 10; k++) {
					const scale = Math.max(...other.sources[i]!.sums) || 1;
					sums.add(own.sums[k]! / scale, other.sources[i]!.sums[k]! / scale);
					const wide = Math.max(...other.sources[i]!.squares) || 1;
					squares.add(own.squares[k]! / wide, other.sources[i]!.squares[k]! / wide);
				}
		for (let k = 0; k < 4; k++) walk(mine.children[k], other.children[k]);
	};
	for (const id of new Set([...cells.moments.keys(), ...theirs.keys()])) walk(cells.moments.get(id), theirs.get(id));
	worst['node light'] = sums.share;
	worst['node squares'] = squares.share;

	const selection = drainMeshSteps(
		ws6AdaptivePartitionSteps({ mesh, moments: cells.moments, productionRoots: 65_536, maxLiveCells: mesh.leafCount + 6000 }),
	);
	if (!selection.ok) return { refused: selection.message };
	const chosen = selection.mesh;
	const regions = drainMeshSteps(
		ws6ValidationRegionsSteps({
			mesh: chosen,
			votes: selection.splitRegions,
			leafPatchKeys,
			displayFootprints: drainSteps(fixedWs6DisplayFootprintSteps(chosen, 0.25)),
		}),
	);
	const spreadFrom = performance.now();
	const spread = await session.spread(regions, chosen);
	const spreadMs = performance.now() - spreadFrom;
	if (!spread) return { refused: gpu.status().refused ?? 'spread' };
	const moved: Ws6PilotStream[] = streams.map((stream) => relocateWs6PilotStream(stream, chosen));
	const expected = drainMeshSteps(ws6PilotSpreadSteps(regions, moved));
	const means = new Off();
	const variances = new Off();
	let lit = 0;
	let onlyOne = 0;
	const compareLight = (mine: Ws6PilotSpread['regions'], other: Ws6PilotSpread['regions']) => {
		for (const id of new Set([...mine.keys(), ...other.keys()])) {
			const [own, their] = [mine.get(id), other.get(id)];
			if (!own || !their) {
				onlyOne++;
				continue;
			}
			lit++;
			if (own[0]!.observedRoots !== their[0]!.observedRoots) onlyOne++;
			else
				for (let c = 0; c < 4; c++) {
					if (!their[c]!.mean) continue;
					means.add(own[c]!.mean / their[c]!.mean, 1);
					variances.add(own[c]!.variance / their[c]!.variance, 1);
				}
		}
	};
	for (const [i, own] of spread.spread.entries()) {
		compareLight(own.regions, expected.spread[i]!.regions);
		compareLight(own.leaves, expected.spread[i]!.leaves);
	}
	worst['region means'] = means.share;
	worst['region variances'] = variances.share;
	session.end();

	/** The tracer, against the CPU's own roots. */
	const traced: Record<string, { cpu: number; gpu: number; moved: number }> = {};
	for (const [light, transport] of contexts.entries()) {
		const byCell = new Map<string, number>();
		let cpu = 0;
		const step = Math.max(1, Math.floor(cycle / roots));
		const some = new Set<number>();
		for (let ordinal = 0; ordinal < cycle; ordinal += step) if (pathAim(transport.pathBudget!, ordinal)) some.add(ordinal);
		if (step > 1) continue;
		const binding = validateForwardProducerBinding(transport, 'r0', 0, cycle);
		if (!binding.ok) return { refused: binding.message };
		for (const ordinal of some) {
			const found: Ws6ReceiverObservation[] = [];
			cpu += collectWs6PilotObservations(traceForwardRoot(transport, 'r0', ordinal, binding), '', found, { channels: false });
			for (const { cellId, weight } of found) byCell.set(cellId, (byCell.get(cellId) ?? 0) + weight);
		}
		let sum = 0;
		for (let at = 0; at < rows.length; at += WORDS) {
			if (rows[at + 3] !== light || rows[at + 1] !== 0) continue;
			const id = leafIds[rows[at]!]!;
			sum += floats[at + 6]!;
			byCell.set(id, (byCell.get(id) ?? 0) - floats[at + 6]!);
		}
		let moved = 0;
		for (const value of byCell.values()) moved += Math.abs(value) / 2;
		traced[lights[light]!] = { cpu, gpu: sum, moved };
	}
	return {
		refused: null,
		worst,
		missing: missing.slice(0, 8),
		missed: missing.length,
		nodes,
		lit,
		onlyOne,
		traced,
		rows: rows.length / WORDS,
		times: { tracedMs, cellsMs, spreadMs },
		status: gpu.status(),
	};
}

/** The pilots of one World after another, taken over where they may be, against the same traced anew. */
export async function pilotsKept(states: readonly { name: string; scene: OpticalScene; setup: ForwardTracerSetup }[]) {
	const perReplicate = 2048;
	const openGpu = () => {
		let rows = new Uint32Array();
		const gpu = createGpuPilotSums({
			onRows(all) {
				rows = all.slice();
			},
		});
		return { gpu, rows: () => rows };
	};
	const kept = openGpu();
	const result = [];
	for (const { name: edit, scene, setup } of states) {
		const asked = await askedOf(scene, setup);
		const contexts = asked.contexts.map((ctx) => ({
			...ctx,
			pathBudget: evenPathBudget('pilots', perReplicate, ctx.launchGuide!.boxes.length)!,
		}));
		const paths = [...scene.occurrences.keys()].sort();
		const run = async ({ gpu, rows }: ReturnType<typeof openGpu>) => {
			const before = gpu.status();
			const from = performance.now();
			const session = gpu.pilots({ ...asked, contexts, scene }, REPLICATES);
			const tallies = await session.trace({ transports: contexts, rootsPerReplicate: perReplicate, clock: createSliceClock(), stopped: () => false });
			const ms = performance.now() - from;
			const cells = tallies && (await session.cells(WS6_ADAPTIVE_FLOOR_M));
			session.end();
			// What stays for the next plan is copied once the session has ended.
			await new Promise((resolve) => setTimeout(resolve, 200));
			const { keptRoots, keptQueries, queries, refused } = gpu.status();
			if (!cells) throw new Error(`${edit}: ${refused}`);
			const own = rows();
			const lines: string[] = [];
			for (let at = 0; at < own.length; at += WORDS) lines.push(own.subarray(at, at + WORDS).join());
			return {
				ms,
				kept: keptRoots - before.keptRoots,
				keptRays: keptQueries - before.keptQueries,
				rays: queries - before.queries,
				parts: {
					rows: lines.sort().join('\n'),
					tallies: JSON.stringify(tallies.map(({ aims, casters }) => [aims, [...casters]])),
					cells: [...cells.light].join(),
					nodes: JSON.stringify([...cells.moments], (_, value) => (value instanceof Float64Array ? [...value] : value)),
				},
			};
		};
		const mine = await run(kept);
		const theirs = await run(openGpu());
		result.push({
			edit,
			lights: contexts.length,
			objects: paths.length,
			kept: mine.kept,
			roots: contexts.length * REPLICATES * perReplicate,
			keptRays: mine.keptRays,
			rays: mine.rays,
			ms: Math.round(mine.ms),
			freshMs: Math.round(theirs.ms),
			apart: Object.keys(mine.parts).filter((part) => mine.parts[part as 'rows'] !== theirs.parts[part as 'rows']),
		});
	}
	return result;
}
