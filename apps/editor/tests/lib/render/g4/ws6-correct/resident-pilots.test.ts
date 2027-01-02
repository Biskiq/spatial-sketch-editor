/** WS6 · a plan made from sums of its pilots, and from the pilots themselves wherever those fail. */
import { describe, expect, it } from 'vitest';
import type { ForwardTransportContext } from '$lib/render/g4/forward-transport';
import { traceForwardRoot, validateForwardProducerBinding } from '$lib/render/g4/forward-transport';
import { pathAim } from '$lib/render/g4/path-budgets';
import { pilotsProve, pilotsUncertain, runResidentPilots } from '$lib/render/g4/resident-pilots';
import type { CasterPilots, PathRecorder, PilotSession, SolveHelp } from '$lib/render/g4/solve-help';
import { runWs6MeshSteps, ws6PilotSpreadSteps, type Ws6PilotStream } from '$lib/render/g4/ws6-adaptive-mesh';
import { WS6_REPLICATE_COUNT } from '$lib/render/g4/ws6-allocation';
import { allocateCausticProductionPlan } from '$lib/render/g4/ws6-caustic-continuation';
import { partitionMomentsSteps } from '$lib/render/g4/ws6-partition-choice';
import { collectWs6PilotObservations, relocateWs6PilotStream, WS6_PILOT_WAVE_ROOTS } from '$lib/render/g4/ws6-pilots';
import { exactCasterPilots } from '$lib/render/gpu-photons/pilot-evidence';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createSliceClock, drainSteps } from '$lib/render/optics/cooperative';
import { createGpuPilotSums } from '$lib/render/gpu-photons/pilot-sums';
import { fakeDevice } from '../../gpu-view/fake-device';
import { mirrorScene } from '../stage-6a-fixtures';

type Step = 'trace' | 'cells' | 'spread';

/** Stands in for the GPU: it traces the roots that it is given on the CPU, and adds them up itself. */
function summer(fails: Step | null) {
	const calls: string[] = [];
	const state = { ended: 0, waves: 0 };
	const pilots: NonNullable<PathRecorder['pilots']> = ({ mesh }) => {
		const streams = new Map<string, { roots: number; a: Ws6PilotStream['a'][number][]; b: Ws6PilotStream['b'][number][] }>();
		const aims = new Map<string, { roots: number; queries: number; noise: number }[]>();
		const casters = new Map<string, Map<string, number[][]>>();
		const areas = new Map(mesh.cells.map((cell) => [cell.cellId, Math.max(1e-12, cell.coveredAreaM2)]));
		const all = () => [...streams].map(([sourceId, own]) => ({ sourceId, ...own }));
		const summed = (roots: readonly number[]): CasterPilots => ({
			positiveRoots: roots.length,
			absoluteTotal: roots.reduce((sum, value) => sum + value, 0),
			absoluteSquares: roots.reduce((sum, value) => sum + value * value, 0),
			maxAbsolute: Math.max(0, ...roots),
		});
		const session: PilotSession = {
			async trace({ transports, rootsPerReplicate }) {
				calls.push('trace');
				if (fails === 'trace') return null;
				const wave = state.waves++;
				return transports.map((transport) => {
					const { sourceId } = transport.source;
					const own = streams.get(sourceId) ?? { roots: 0, a: [], b: [] };
					streams.set(sourceId, own);
					own.roots += (WS6_REPLICATE_COUNT * rootsPerReplicate) / 2;
					const budget = transport.pathBudget!;
					const byAim = aims.get(sourceId) ?? [budget.general, ...budget.aimed].map(() => ({ roots: 0, queries: 0, noise: 0 }));
					aims.set(sourceId, byAim);
					const met = casters.get(sourceId) ?? new Map<string, number[][]>();
					casters.set(sourceId, met);
					for (let replicate = 0; replicate < WS6_REPLICATE_COUNT; replicate++) {
						const binding = validateForwardProducerBinding(transport, `r${replicate}`, 0, rootsPerReplicate);
						if (!binding.ok) throw new Error(binding.message);
						const half = replicate % 2 ? own.b : own.a;
						for (let ordinal = 0; ordinal < rootsPerReplicate; ordinal++) {
							const aim = pathAim(budget, ordinal);
							if (!aim) continue;
							const trace = traceForwardRoot(transport, `r${replicate}`, ordinal, binding);
							const before = half.length;
							const score = collectWs6PilotObservations(trace, `${wave}:${replicate}:${ordinal}`, half, { channels: true });
							const entry = byAim[aim.box + 1]!;
							entry.roots++;
							entry.queries += trace.stats.queries;
							for (const { cellId, channelWeights } of half.slice(before))
								entry.noise += channelWeights!.reduce((sum, value) => sum + value * value, 0) / areas.get(cellId)!;
							const caster = trace.firstCasterOccurrencePath;
							if (caster === undefined || !(score > 0)) continue;
							const lists = met.get(caster) ?? Array.from({ length: WS6_REPLICATE_COUNT }, () => []);
							lists[replicate]!.push(score);
							met.set(caster, lists);
						}
					}
					return {
						aims: byAim.map((entry) => ({ ...entry })),
						casters: new Map([...met].map(([path, lists]) => [path, lists.map(summed)])),
					};
				});
			},
			exactly: async (sourceId, caster) => casters.get(sourceId)!.get(caster)!.map(summed),
			async cells(floorM) {
				calls.push('cells');
				if (fails === 'cells') return null;
				const leafIds = mesh.cells.filter((cell) => cell.isLeaf).map((cell) => cell.cellId).sort();
				const at = new Map(leafIds.map((id, i) => [id, i]));
				const light = new Float64Array(WS6_REPLICATE_COUNT * leafIds.length);
				for (const { a, b } of all())
					for (const { cellId, rootId, weight } of [...a, ...b])
						light[Number(rootId.split(':')[1]) * leafIds.length + at.get(cellId)!]! += weight;
				return { moments: drainSteps(partitionMomentsSteps({ mesh, streams: all(), floorM })), leafIds, light };
			},
			async spread(regions, chosen) {
				calls.push('spread');
				if (fails === 'spread') return null;
				const moved = all().map((stream) => relocateWs6PilotStream(stream, chosen));
				const run = await runWs6MeshSteps(ws6PilotSpreadSteps(regions, moved), createSliceClock(), () => false);
				return run!.value;
			},
			end: async () => void state.ended++,
		};
		return session;
	};
	return { pilots, calls, state };
}

/** The CPU has the last word on every root that nobody recorded. */
const record: PathRecorder['record'] = () => ({ records: async () => null, end: () => {} });

const rounded = (value: unknown) =>
	JSON.parse(JSON.stringify(value, (_, own) => (typeof own === 'number' && !Number.isInteger(own) ? Number(own.toPrecision(9)) : own)));

describe('a plan from sums of its pilots', () => {
	it('is the plan of the pilots themselves, whichever step gives up', async () => {
		const fixture = await mirrorScene({ twoSources: true });
		expect((await fixture.host.run(1, fixture.epoch(), fixture.d1Job())).status).toBe('published');
		const planOf = async (paths: PathRecorder) => {
			const capacity = createOpticalCapacity();
			const planned = await allocateCausticProductionPlan({
				scene: fixture.world.scene,
				d1: fixture.host,
				epoch: fixture.epoch(),
				job: fixture.causticJob({ rootsPerReplicate: 8192, cellSizeM: 0.5, maxLeaves: 4096, pathBudgets: true }),
				id: 2,
				stopped: () => false,
				observers: { paths, capacity },
			});
			if (!planned.ok) throw new Error(JSON.stringify(planned));
			// Receivers may stay for the next plan; nothing of the job does.
			expect(capacity.stats().byClass['job-scratch']).toEqual({ gpu: 0, cpu: 0 });
			const { sources, partitionRefinement, terminalTargets } = planned.plan;
			return rounded({ sources, partitionRefinement, terminalTargets });
		};
		const expected = await planOf({ record });
		const ran = { trace: ['trace'], cells: ['trace', 'cells'], spread: ['trace', 'cells', 'spread'] };
		for (const fails of [null, 'trace', 'cells', 'spread'] as const) {
			const gpu = summer(fails);
			expect(await planOf({ record, pilots: gpu.pilots })).toEqual(expected);
			expect([...new Set(gpu.calls)]).toEqual(ran[fails ?? 'spread']);
			expect(gpu.state.ended).toBeGreaterThan(0);
		}
	}, 120_000);
});

describe('pilots that are ended while they are opened', () => {
	async function opening() {
		const fixture = await mirrorScene({ twoSources: true });
		expect((await fixture.host.run(1, fixture.epoch(), fixture.d1Job())).status).toBe('published');
		const capacity = createOpticalCapacity();
		const real = fakeDevice();
		(real.device as { limits: unknown }).limits = { maxBufferSize: 2 ** 30, maxStorageBufferBindingSize: 2 ** 30, maxComputeWorkgroupsPerDimension: 65535 };
		const own = createGpuPilotSums({ capacity, device: async () => real.device });
		const scratch = () => capacity.stats().byClass['job-scratch'];
		const pilotBytes = () => capacity.stats().scratchOwners?.['gpu-pilot-sums']?.cpu ?? 0;
		const plan = (pilots: NonNullable<PathRecorder['pilots']>, stopped: () => boolean) =>
			allocateCausticProductionPlan({
				scene: fixture.world.scene,
				d1: fixture.host,
				epoch: fixture.epoch(),
				job: fixture.causticJob({ rootsPerReplicate: 8192, cellSizeM: 0.5, maxLeaves: 4096, pathBudgets: true }),
				id: 2,
				stopped,
				observers: { paths: { record, pilots }, capacity },
			});
		return { real, own, scratch, pilotBytes, plan };
	}

	it('give back what this side holds before a plan that was stopped has left', async () => {
		const { own, scratch, pilotBytes, plan } = await opening();
		let seen = 0;
		const planned = await plan(own.pilots, () => (seen = Math.max(seen, pilotBytes())) > 0);
		expect(planned.ok).toBe(false);
		expect(seen).toBeGreaterThan(0);
		expect(scratch().cpu).toBe(0);
	}, 20_000);

	it.each(['room', 'pace', 'answer'] as const)('do not keep a stopped plan waiting for what the GPU has yet to say: %s', async (kind) => {
		const { real, own, scratch, plan } = await opening();
		const make = real.device.createBuffer.bind(real.device);
		let asked = 0;
		const never = () => (asked++, new Promise<never>(() => {}));
		(real.device as { createBuffer: unknown }).createBuffer = (descriptor: Parameters<typeof make>[0]) => {
			const buffer = make(descriptor);
			const { label } = descriptor;
			if (kind === 'answer' && label === 'gpu-pilot-sums:read') (buffer as { mapAsync: unknown }).mapAsync = never;
			// The first step has made what it asks the roots with.
			if (kind === 'room' && label === 'gpu-pilot-sums:asked') (real.device as { popErrorScope: unknown }).popErrorScope = never;
			if (kind === 'pace' && label === 'gpu-pilot-sums:asked')
				(real.device.queue as { onSubmittedWorkDone: unknown }).onSubmittedWorkDone = never;
			return buffer;
		};
		// Stopped only once it waits for what does not come. Of its pieces it sends one ahead.
		const enough = kind === 'pace' ? 2 : 1;
		const planned = await plan(own.pilots, () => asked >= enough);
		expect(asked).toBeGreaterThanOrEqual(enough);
		expect(planned.ok).toBe(false);
		expect(scratch().cpu).toBe(0);
		if (kind === 'pace') expect(scratch().gpu).toBeGreaterThan(0);
	}, 20_000);

	it('do not wait for that until the GPU has said whether it has room', async () => {
		const { real, own, scratch, pilotBytes, plan } = await opening();
		let input: Parameters<typeof own.pilots> | null = null;
		await plan(
			(...given) => {
				input = given;
				return summer('trace').pilots(...given);
			},
			() => input !== null,
		);
		const answers: (() => void)[] = [];
		(real.device as { popErrorScope: unknown }).popErrorScope = () =>
			new Promise((resolve) => answers.push(() => resolve(null)));
		const session = own.pilots(...input!);
		const answer = async () => {
			for (const own of answers.splice(0)) own();
			await new Promise((resolve) => setTimeout(resolve, 1));
		};
		// The tables that all share come first; then it asks for buffers of its own.
		for (let round = 0; round < 50 && scratch().gpu === 0; round++) await answer();
		expect(pilotBytes()).toBeGreaterThan(0);
		await session.end();
		expect(scratch().cpu).toBe(0);
		// What the GPU was asked for stays charged until it has answered and is done.
		expect(scratch().gpu).toBeGreaterThan(0);
		for (let round = 0; round < 50 && scratch().gpu > 0; round++) await answer();
		expect(scratch()).toEqual({ gpu: 0, cpu: 0 });
	}, 20_000);
});

describe('the work of a plan', () => {
	it('is the same where a GPU gathers: one pilot, no gather of its own, and no source above the budget', async () => {
		const fixture = await mirrorScene({ twoSources: true, dielectric: true });
		expect((await fixture.host.run(1, fixture.epoch(), fixture.d1Job())).status).toBe('published');
		const budget = { rootsPerReplicate: 4096, cellSizeM: 0.5, maxLeaves: 4096, pathBudgets: true };
		const planOf = async (help?: SolveHelp) => {
			const gpu = summer(null);
			const planned = await allocateCausticProductionPlan({
				scene: fixture.world.scene,
				d1: fixture.host,
				epoch: fixture.epoch(),
				job: fixture.causticJob(budget),
				id: 2,
				stopped: () => false,
				observers: { paths: { record, pilots: gpu.pilots }, capacity: createOpticalCapacity(), ...(help ? { helpers: help } : {}) },
			});
			if (!planned.ok) throw new Error(JSON.stringify(planned));
			return { plan: planned.plan, sessions: gpu.state.ended };
		};
		let gathers = 0;
		const device: SolveHelp = {
			beginSolve: () => ({
				refused: () => null,
				gathersOnDevice: () => true,
				gather: () => void gathers++,
				trace: () => {},
				gatherers: () => [],
				tracers: () => [],
				smoothers: () => [],
				end: () => {},
			}),
		};
		const [alone, helped] = [await planOf(), await planOf(device)];
		const cap = WS6_REPLICATE_COUNT * budget.rootsPerReplicate;
		// The pilots ask for more than the budget has, so there is something to spend more on.
		expect(helped.plan.sources.some(({ planReasons }) => planReasons.some((why) => why.startsWith('predicted-target-shortfall:')))).toBe(true);
		expect(helped.plan.sources.map(({ targetRoots, capRoots }) => [targetRoots, capRoots])).toEqual(helped.plan.sources.map(() => [cap, cap]));
		expect(helped.plan.workRoots).toBe(cap * helped.plan.sources.length);
		expect(rounded(helped.plan.sources)).toEqual(rounded(alone.plan.sources));
		expect([helped.sessions, gathers]).toEqual([alone.sessions, 0]);
	}, 60_000);
});

describe('evidence of a caster', () => {
	const pilotsOf = (lights: readonly number[]): CasterPilots[] =>
		Array.from({ length: WS6_REPLICATE_COUNT }, (_, r) => {
			const own = lights.filter((_, i) => i % WS6_REPLICATE_COUNT === r);
			return {
				positiveRoots: own.length,
				absoluteTotal: own.reduce((sum, value) => sum + value, 0),
				absoluteSquares: own.reduce((sum, value) => sum + value * value, 0),
				maxAbsolute: Math.max(0, ...own),
			};
		});
	const even = (count: number, value = 1) => new Array<number>(count).fill(value);

	it('keeps the thresholds, and says where a sum cannot tell', () => {
		expect(pilotsProve(pilotsOf([2 ** -21, ...even(63, 2 ** -25)]))).toBe(false);
		expect(pilotsProve(pilotsOf(even(64)))).toBe(true);
		expect(pilotsProve(pilotsOf(even(63)))).toBe(false);
		expect(pilotsUncertain(pilotsOf(even(64)))).toBe(true);
		expect(pilotsUncertain(pilotsOf(even(4000)))).toBe(false);
		// Light whose square was lost proves nothing.
		const lost = pilotsOf(even(640)).map((own) => ({ ...own, absoluteSquares: 0 }));
		expect(pilotsProve(lost)).toBe(false);
		expect(pilotsUncertain(lost)).toBe(true);
	});

	it('is the same from the rows in whatever order they landed', () => {
		const roots = Array.from({ length: 300 }, (_, i) => ({ replicate: i % 8, caster: i % 3, light: 10 ** (-(i % 11)) * (1 + i / 7) }));
		const rowsOf = (order: readonly (typeof roots)[number][]) => {
			const words = new Uint32Array(24 * order.length);
			const floats = new Float32Array(words.buffer);
			for (const [i, { replicate, caster, light }] of order.entries())
				for (const place of [0, 1]) {
					words.set([0, replicate, place | (2 << 8) | (caster << 16), 0], 24 * i + 12 * place);
					floats[24 * i + 12 * place + 6] = light / 2;
				}
			return words;
		};
		const of = (order: typeof roots) => exactCasterPilots({ rows: rowsOf(order), light: 0, caster: 1, replicates: 8 });
		const expected = of(roots);
		expect(expected.reduce((sum, { positiveRoots }) => sum + positiveRoots, 0)).toBe(100);
		expect(of([...roots].reverse())).toEqual(expected);
		expect(of([...roots].sort((a, b) => a.light - b.light))).toEqual(expected);
	});

	it('asks the rows where the sums cannot tell, and goes by them', async () => {
		const asked: string[] = [];
		const transport = { source: { sourceId: 'sun' }, pathBudget: { stream: 's', cycle: 2048, general: 1024, aimed: [1024] } };
		const waves: number[] = [];
		const run = (exact: readonly number[]) =>
			runResidentPilots({
				session: {
					trace: async () => [{ aims: [{ roots: 1024, queries: 1024, noise: 1 }, { roots: 1024, queries: 1024, noise: 1 }], casters: new Map([['glass', pilotsOf(even(64))]]) }],
					exactly: async (sourceId: string, caster: string) => {
						asked.push(`${sourceId}:${caster}`);
						return pilotsOf(exact);
					},
				} as unknown as PilotSession,
				sources: [{ requiredCasters: ['glass'], openWave: (wave) => (waves.push(wave), transport as unknown as ForwardTransportContext) }],
				clock: createSliceClock(),
				shouldStop: () => false,
			});
		expect((await run(even(64)))!.get('sun')).toMatchObject({ evidenceSatisfied: true, rootsPerReplicate: WS6_PILOT_WAVE_ROOTS / 8 });
		expect(waves).toEqual([0]);
		expect((await run([...even(63), 0.99]))!.get('sun')).toMatchObject({ evidenceSatisfied: false, sparseCasters: ['glass'] });
		expect(waves).toEqual([0, 0, 1]);
		expect(asked).toHaveLength(3);
	});
});
