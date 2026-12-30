/** Light of the skies taken over from the World before, against the same light gathered afresh. */
import { GATHER_BATCHES, openGatherBlocks, reverseReceiverOf, type GatherRequest, type GatherSetup } from '$lib/render/g4/gather-block';
import { freezeReverseGatherSteps } from '$lib/render/g4/reverse-gather-dispatch';
import { openReverseGather } from '$lib/render/g4/reverse-planar-gather';
import { GATHERED_PLANE } from '$lib/render/g4/solve-help';
import type { ForwardTransportContext } from '$lib/render/g4/forward-surface-address';
import { gatherSheetsSteps, isGatheredSource } from '$lib/render/g4/receiver-gather';
import { reflectedSourcesOf } from '$lib/render/g4/reflected-gather';
import { createGpuGatherTracer } from '$lib/render/gpu-photons/gather-tracer';
import { openDevice, type GpuDevice } from '$lib/render/gpu-view/device';
import { drainSteps } from '$lib/render/optics/cooperative';
import { OpticalScene } from '$lib/render/optics/scene';
import type { PhotonProblem } from './problem';

type Update = PhotonProblem['update'];
type Edit = { readonly name: string; readonly path?: string; readonly by?: readonly [number, number, number]; readonly seed?: number };

/** One edit after another; all but the first name what is moved, and by how much from where it began. */
const EDITS: readonly Edit[] = [
	{ name: 'before' },
	{ name: 'nothing changed' },
	{ name: 'a bench moved', path: 'bench', by: [0.3, 0, -0.7] },
	{ name: 'an orb moved', path: 'orb', by: [-0.6, 0, 0.4] },
	{ name: 'a bench lifted into the light', path: 'bench', by: [0, 1.1, 0] },
	{ name: 'all moved back' },
	{ name: 'a sheet moved', path: 'pane', by: [0, 0.05, 0] },
	{ name: 'other draws', seed: 54321 },
	{ name: 'moved out of the World', path: 'orb', by: [0, 0, 400] },
];

/** What goes wrong while light is gathered, and how much of it a later World may still take over. */
type Fault = 'mixed' | 'unread' | 'unreadable' | 'no-room' | 'no-kernel';
const FAULTS: readonly { readonly name: Fault; readonly then: readonly ('none' | 'all')[] }[] = [
	{ name: 'mixed', then: ['none', 'all'] },
	{ name: 'unread', then: ['none', 'all'] },
	{ name: 'unreadable', then: ['none', 'all'] },
	{ name: 'no-room', then: ['none', 'all'] },
	{ name: 'no-kernel', then: ['none', 'none', 'all'] },
];
/** One block in so many is left to somebody else in a mixed run. */
const ELSEWHERE = 5;

/** Has the device fail in one way until it is told to stop. */
function breaking(device: GpuDevice, fault: Fault | null): () => void {
	const own = device as unknown as Record<string, unknown> & { [name: string]: (...input: never[]) => unknown };
	const wrap = (name: string, by: (real: (...input: never[]) => unknown) => (...input: never[]) => unknown) => {
		own[name] = by((own[name] as (...input: never[]) => unknown).bind(device));
		return () => void delete own[name];
	};
	if (fault === 'unreadable')
		return wrap('createBuffer', (real) => (...input) => {
			const buffer = real(...input) as { mapAsync: unknown };
			buffer.mapAsync = () => Promise.reject(new Error('unreadable'));
			return buffer;
		});
	if (fault === 'no-room')
		return wrap('popErrorScope', (real) => (...input) => (real(...input) as Promise<unknown>).then(() => new Error('no-room')));
	if (fault === 'no-kernel')
		return wrap('createComputePipelineAsync', (real) => (...input) =>
			(input[0] as { compute: { entryPoint: string } }).compute.entryPoint === 'takeOver' ? Promise.reject(new Error('no-kernel')) : real(...input));
	return () => {};
}

type CellsOf = (scene: OpticalScene) => GatherSetup['cells'];

/** The cells that the reverse integral owns while the GPU gathers, as a solve settles them. */
function ownedBy(scene: OpticalScene, contexts: readonly ForwardTransportContext[], sources: GatherSetup['sources'], cells: GatherSetup['cells']) {
	const { fog, weather, rectEmitters } = contexts[0]!;
	return drainSteps(
		freezeReverseGatherSteps({
			mode: 'resident-integrated',
			deviceGather: true,
			sources,
			count: cells.count,
			receiver: (i) => reverseReceiverOf(cells, i),
			open: () => openReverseGather({ scene, fog, weather, rectEmitters }, drainSteps(gatherSheetsSteps(scene, sources))),
		}),
	);
}

function gatherer(device: GpuDevice, contexts: readonly ForwardTransportContext[], cellsOf: CellsOf, owned = false) {
	const sources = contexts.map(({ source }) => source).filter(isGatheredSource);
	const sampleCounts = sources.map((source) =>
		source.kind === 'distant'
			? Math.max(...source.irradiance.map(Math.abs)) < 1
				? 2
				: 16
			: source.field.kind === 'uniform'
				? 4
				: 8,
	);
	return async (tracer: ReturnType<typeof createGpuGatherTracer>, scene: OpticalScene, seed: number, fault: Fault | null = null) => {
		const { fog, weather, rectEmitters, shading } = contexts[0]!;
		const setup: GatherSetup = {
			cells: cellsOf(scene),
			sources,
			sheetCount: drainSteps(gatherSheetsSteps(scene)).byPath.size,
			air: { fog, weather, rectEmitters } as GatherSetup['air'],
			seed,
			receivers: shading,
			surfaces: shading,
			...(owned ? { reverse: ownedBy(scene, contexts, sources, cellsOf(scene)) } : {}),
		};
		let tell = () => {};
		const from = performance.now();
		const held = tracer.gather({ scene, setup, keep: true, samples: sampleCounts, onRoom: () => tell() });
		for (let i = 0; i < 3000 && !(held.helpers()[0]?.room! > 0) && !tracer.status().refused; i++) await new Promise((resolve) => setTimeout(resolve, 10));
		const [helper] = held.helpers();
		if (!helper) throw new Error(`no-gatherer: ${tracer.status().refused}`);
		const blocks: Promise<unknown>[] = [];
		const reflected = reflectedSourcesOf(sources, shading.values());
		const requests: GatherRequest[] = [];
		for (const [source, src] of sources.entries()) {
			for (let i = 0; i < Math.ceil(setup.cells.count / 256); i++) {
				requests.push({
					source,
					from: 256 * i,
					to: Math.min(setup.cells.count, 256 * (i + 1)),
					samples: sampleCounts[source]!,
					batches: GATHER_BATCHES,
					batch: null,
					visit: 0,
				});
			}
			if (reflected.has(src.sourceId)) {
				for (let batch = 0; batch < GATHER_BATCHES; batch++) {
					for (let from = 0; from < setup.cells.count; from += 1024) {
						requests.push({
							source,
							from,
							to: Math.min(from + 1024, setup.cells.count),
							samples: 2,
							batches: GATHER_BATCHES,
							batch,
							visit: 0,
						});
					}
				}
			}
		}
		const mine = requests.filter((_, i) => fault !== 'mixed' || i % ELSEWHERE > 0);
		for (const request of mine) {
			while (helper.room <= 0) await new Promise<void>((resolve) => (tell = resolve));
			blocks.push(helper.gather(request));
		}
		const refused = (await Promise.all(blocks)).filter((block) => !block).length;
		const mend = breaking(device, fault === 'no-kernel' ? null : fault);
		const planes = held.kept!()!;
		held.end();
		/** What is kept is copied out of the planes when they are let go of, faults and all. */
		const leave = async () => {
			planes.letGo();
			await device.queue.onSubmittedWorkDone();
			await new Promise((resolve) => setTimeout(resolve, 50));
			mend();
		};
		if (fault === 'unread' || fault === 'unreadable') {
			const lost = fault === 'unread' || (await planes.notes().then((found) => !found, () => true));
			await leave();
			return { refused: lost ? 0 : 1, notes: null, light: [], ms: 0, repair: tracer.status().repair, setup, samples: sampleCounts };
		}
		const notes = await planes.notes();
		const ms = performance.now() - from;
		const light = [];
		for (const s of sources.keys()) light.push(await planes.read(s));
		await leave();
		return { refused, notes, light, ms, repair: tracer.status().repair, setup, samples: sampleCounts };
	};
}
type Gathered = Awaited<ReturnType<ReturnType<typeof gatherer>>>;

function compared(mine: Gathered, theirs: Gathered) {
	let apart = 0;
	let lit = 0;
	for (const [s, light] of theirs.light.entries())
		for (let i = 0; i < light!.length; i++) {
			if (light![i] !== 0) lit++;
			if (light![i] !== mine.light[s]![i]) apart++;
		}
	const text = (notes: Gathered['notes']) => JSON.stringify(notes, (_, value) => (ArrayBuffer.isView(value) ? Array.from(value as Float64Array) : value));
	return { apart, lit, sameNotes: mine.notes !== null && text(mine.notes) === text(theirs.notes), refused: mine.refused + theirs.refused };
}

export async function gatherRepaired(update: Update, contexts: readonly ForwardTransportContext[], cellsOf: CellsOf) {
	const device = (await openDevice())!;
	const gather = gatherer(device, contexts, cellsOf);
	const own = createGpuGatherTracer({ device: async () => device });
	const result = [];
	for (const { name, path, by, seed = 12345 } of EDITS) {
		const wanted = update.changed.filter((record) => {
			const surface = update.materials.find(({ id }) => record.materials.includes(id))?.surface;
			return path === 'pane' ? surface?.kind === 'thin-sheet' : path && record.path.includes(path);
		});
		if (path && !wanted.length) throw new Error(`nothing-called-${path}`);
		const moved = new Set(path === 'pane' ? wanted.slice(0, 1) : wanted);
		const changed = update.changed.map((record) =>
			moved.has(record) ? { ...record, world: record.world.map((value, i) => value + (i >= 12 && i < 15 ? by![i - 12]! : 0)) } : record,
		);
		const scene = new OpticalScene();
		const installed = scene.install({ ...update, changed } as Update);
		if (installed.status !== 'installed') throw new Error(installed.reason);
		const mine = await gather(own, scene, seed);
		const fresh = createGpuGatherTracer({ device: async () => device });
		const theirs = await gather(fresh, scene, seed);
		fresh.release();
		result.push({
			edit: name,
			...mine.repair,
			...compared(mine, theirs),
			ms: Math.round(mine.ms),
			freshMs: Math.round(theirs.ms),
		});
	}
	own.release();
	return result;
}

/** The cell whose value stands at a place of the planes. */
function cellAt(at: number, cells: number): number {
	if (at < GATHERED_PLANE.moments * cells) return Math.floor(at / 3) % cells;
	if (at < GATHERED_PLANE.reflected * cells) return Math.floor((at - GATHERED_PLANE.moments * cells) / 40);
	return Math.floor((at - (at < GATHERED_PLANE.shown * cells ? GATHERED_PLANE.reflected : GATHERED_PLANE.shown) * cells) / 3) % cells;
}

/**
 * The integral's cells beside a gather on the GPU: they hold what this thread computes, all others hold
 * what they would without them, and edits that keep light come to the same as a gather afresh.
 */
export async function gatherOwned(update: Update, contexts: readonly ForwardTransportContext[], cellsOf: CellsOf) {
	const device = (await openDevice())!;
	const [gather, points] = [true, false].map((owned) => gatherer(device, contexts, cellsOf, owned));
	const own = createGpuGatherTracer({ device: async () => device });
	const result = [];
	for (const edit of ['before', 'nothing changed', 'a bench moved', 'all moved back']) {
		const { path, by } = EDITS.find(({ name }) => name === edit)!;
		const changed = update.changed.map((record) =>
			path && record.path.includes(path) ? { ...record, world: record.world.map((value, i) => value + (i >= 12 && i < 15 ? by![i - 12]! : 0)) } : record,
		);
		const scene = new OpticalScene();
		const installed = scene.install({ ...update, changed } as Update);
		if (installed.status !== 'installed') throw new Error(installed.reason);
		const mine = await gather!(own, scene, 12345);
		const fresh = createGpuGatherTracer({ device: async () => device });
		const [theirs, without] = [await gather!(fresh, scene, 12345), await points!(fresh, scene, 12345)];
		fresh.release();
		const { cells, sources, reverse } = mine.setup;
		const blocks = openGatherBlocks(scene, drainSteps(gatherSheetsSteps(scene, sources)), mine.setup);
		let [ownedCells, ownedLit, worst, othersApart, integralMs] = [0, 0, 0, 0, 0];
		for (const [source, light] of mine.light.entries()) {
			const table = new Set(reverse!.rows.find((row) => row.source === source)?.cells);
			for (let at = 0; at < light!.length; at++)
				if (!table.has(cellAt(at, cells.count)) && light![at] !== without.light[source]![at]) othersApart++;
			for (const cell of table) {
				const from = performance.now();
				const block = drainSteps(blocks.steps({ source, from: cell, to: cell + 1, samples: mine.samples[source]!, batches: GATHER_BATCHES, batch: null, visit: 0 }));
				integralMs += performance.now() - from;
				const most = Math.max(...block.sums.map(Math.abs), 1e-30);
				ownedCells++;
				if (most > 1e-30) ownedLit++;
				for (let k = 0; k < block.sums.length; k++)
					worst = Math.max(worst, Math.abs(light![3 * (Math.floor(k / 3) * cells.count + cell) + (k % 3)]! - block.sums[k]!) / most);
				for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(light![GATHERED_PLANE.shown * cells.count + 3 * cell + c]! - block.shown![c]!) / most);
			}
		}
		result.push({
			edit,
			...mine.repair,
			...compared(mine, theirs),
			ownedCells,
			ownedLit,
			worst,
			othersApart,
			integralMs: Math.round(integralMs),
			ms: Math.round(mine.ms),
			pointsMs: Math.round(without.ms),
			reasons: Object.fromEntries(reverse!.excluded.map(({ source, reason, cells: n }) => [`${source}:${reason}`, n])),
		});
	}
	own.release();
	return result;
}

/** After each fault the next World gathers the same light as if nothing had been kept, and then keeps it. */
export async function gatherAfterFaults(update: Update, contexts: readonly ForwardTransportContext[], cellsOf: CellsOf) {
	const device = (await openDevice())!;
	const gather = gatherer(device, contexts, cellsOf);
	const scene = new OpticalScene();
	const installed = scene.install(update);
	if (installed.status !== 'installed') throw new Error(installed.reason);
	const other = createGpuGatherTracer({ device: async () => device });
	const fresh = await gather(other, scene, 12345);
	other.release();
	const result = [];
	for (const { name, then } of FAULTS) {
		const tracer = createGpuGatherTracer({ device: async () => device });
		await gather(tracer, scene, 12345, name === 'no-kernel' ? null : name);
		for (const [i, wanted] of then.entries()) {
			const mend = breaking(device, name === 'no-kernel' && wanted === 'none' ? name : null);
			const mine = await gather(tracer, scene, 12345);
			mend();
			const { taken, cells } = mine.repair;
			result.push({ name: `${name}, World ${i + 1} after`, wanted, asWanted: taken === (wanted === 'all' ? cells : 0), taken, cells, declined: mine.repair.declined, ...compared(mine, fresh) });
		}
		tracer.release();
	}
	return result;
}
