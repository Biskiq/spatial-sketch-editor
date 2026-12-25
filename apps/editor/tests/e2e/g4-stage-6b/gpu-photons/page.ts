/** The same roots by both tracers, compared one by one. */
import { NO_CASTER, DEPOSIT, DEPOSIT_WORDS, ROOT, ROOT_BITS, ROOT_STATE, ROOT_WORDS } from '$lib/render/g4/photon-records';
import type { PhotonRecords } from '$lib/render/g4/photon-records';
import type { ForwardBlock, ForwardBlockTracer } from '$lib/render/g4/forward-blocks';
import { traceForwardRoot, type ForwardRootTraceResult } from '$lib/render/g4/forward-transport';
import type { OrderedRootRange } from '$lib/render/g4/measure-types';
import { openForwardTracer } from '$lib/render/g4/ws6-caustic-continuation';
import { spectralBundlePower } from '$lib/render/g4/wavelength-lanes';
import { createGpuPhotonTracer } from '$lib/render/gpu-photons/photon-tracer';
import { drainSteps } from '$lib/render/optics/cooperative';
import { OpticalScene } from '$lib/render/optics/scene';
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

Object.assign(window, {
	compare: async (name: string, blocks: number) => {
		const [text, bytes] = await Promise.all([
			fetch(`/photons/${name}.json`).then((r) => r.text()),
			fetch(`/photons/${name}.bin`).then((r) => r.arrayBuffer()),
		]);
		const { update, setup } = decode(text, bytes) as PhotonProblem;
		const scene = new OpticalScene();
		const installed = scene.install(update);
		if (installed.status !== 'installed') throw new Error(installed.reason);
		const tracer = await openForwardTracer(scene, setup);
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
