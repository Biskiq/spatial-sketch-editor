/** The same roots by both tracers, compared one by one. */
import { NO_CASTER, DEPOSIT, DEPOSIT_WORDS, ROOT, ROOT_BITS, ROOT_STATE, ROOT_WORDS } from '$lib/render/g4/photon-records';
import type { PhotonRecords } from '$lib/render/g4/photon-records';
import type { ForwardBlock, ForwardBlockTracer } from '$lib/render/g4/forward-blocks';
import { traceForwardRoot, type ForwardRootTraceResult } from '$lib/render/g4/forward-transport';
import type { OrderedRootRange } from '$lib/render/g4/measure-types';
import { openForwardTracer } from '$lib/render/g4/ws6-caustic-continuation';
import { spectralBundlePower } from '$lib/render/g4/wavelength-lanes';
import { createGpuPhotonTracer } from '$lib/render/gpu-photons/photon-tracer';
import { GATHER_BATCHES, openGatherBlocks, type GatherBlock, type GatherCells, type GatherRequest, type GatherSetup } from '$lib/render/g4/gather-block';
import { gatherSheetsSteps, isGatheredSource } from '$lib/render/g4/receiver-gather';
import { reflectsBroadly } from '$lib/render/g4/reflected-gather';
import { createGpuGatherTracer } from '$lib/render/gpu-photons/gather-tracer';
import { drainSteps } from '$lib/render/optics/cooperative';
import { OpticalScene } from '$lib/render/optics/scene';
import { packScene } from '$lib/render/gpu-view/scene-pack';
import { Vector3 } from 'three';
import { decode } from '../gpu-parity/codec';
import type { PhotonProblem } from './problem';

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
	const { update, setup } = decode(text, bytes) as PhotonProblem;
	const scene = new OpticalScene();
	const installed = scene.install(update);
	if (installed.status !== 'installed') throw new Error(installed.reason);
	return { scene, setup, tracer: await openForwardTracer(scene, setup) };
}

/** Cells on whatever the World shows: every triangle, cut until its pieces are small. */
function cellsOf(scene: OpticalScene, most: number): GatherCells {
	const pieces: { corners: Vector3[]; material: string }[] = [];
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
					pieces.push({ corners: [a, b, c], material: material.drawableId ?? material.id });
			}
		}
	}
	const step = Math.max(1, pieces.length / most);
	const kept = Array.from({ length: Math.min(most, pieces.length) }, (_, i) => pieces[Math.floor(i * step)]!);
	const materials = [...new Set(kept.map(({ material }) => material))];
	const areas = kept.map(({ corners: [a, b, c] }) => new Vector3().subVectors(b!, a!).cross(new Vector3().subVectors(c!, a!)).length() / 2);
	return {
		count: kept.length,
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
	};
}

/** Every sample that cells gather, by both, with the same draws. */
async function gathered(name: string, most: number) {
	const { scene, tracer, setup: { plan } } = await worldOf(name);
	const contexts = plan.sources.map(({ sourceId }) => tracer.transportOf(sourceId));
	const { shading, fog, weather, rectEmitters } = contexts[0]!;
	const sources = contexts.map(({ source }) => source).filter(isGatheredSource);
	const setup: GatherSetup = {
		cells: cellsOf(scene, most),
		sources,
		air: { fog, weather, rectEmitters } as GatherSetup['air'],
		seed: 12345,
		receivers: shading,
		surfaces: shading,
	};
	const blocks = openGatherBlocks(scene, drainSteps(gatherSheetsSteps(scene)), setup);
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
	const kinds: Record<string, { cells: number; apart: number; returned: number; samples: number; cpu: number; gpu: number; squares: number; moved: number; shown: number; examples: unknown[] }> = {};
	for (const [i, request] of requests.entries()) {
		const id = `${sources[request.source]!.sourceId}${request.batch === null ? '' : ' mirrored'}`;
		const sum = (kinds[id] ??= { cells: 0, apart: 0, returned: 0, samples: 0, cpu: 0, gpu: 0, squares: 0, moved: 0, shown: 0, examples: [] });
		const mine = answers[i];
		if (!mine) {
			sum.returned++;
			continue;
		}
		const from = performance.now();
		const own = drainSteps(blocks.steps(request));
		cpuMs += performance.now() - from;
		sum.samples += own.cells.length;
		for (let cell = 0; cell < request.to - request.from; cell++) {
			const area = setup.cells.frames[4 * (request.from + cell) + 3]!;
			const light = (block: GatherBlock) => [0, 1, 2].reduce((total, c) => total + block.sums[3 * cell + c]!, 0) * area;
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
	return { kinds, gpuMs, cpuMs, cells: setup.cells.count, status: gpu.status() };
}

Object.assign(window, {
	gathered,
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
