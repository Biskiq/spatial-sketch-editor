/** Light of the skies taken over from the World before, against the same light gathered afresh. */
import { GATHER_BATCHES, type GatherRequest, type GatherSetup } from '$lib/render/g4/gather-block';
import type { ForwardTransportContext } from '$lib/render/g4/forward-surface-address';
import { gatherSheetsSteps, isGatheredSource } from '$lib/render/g4/receiver-gather';
import { createGpuGatherTracer } from '$lib/render/gpu-photons/gather-tracer';
import { openDevice } from '$lib/render/gpu-view/device';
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

export async function gatherRepaired(
	update: Update,
	contexts: readonly ForwardTransportContext[],
	cellsOf: (scene: OpticalScene) => GatherSetup['cells'],
) {
	const device = (await openDevice())!;
	const samples = 4;
	const sources = contexts.map(({ source }) => source).filter(isGatheredSource);
	const gather = async (tracer: ReturnType<typeof createGpuGatherTracer>, scene: OpticalScene, seed: number) => {
		const { fog, weather, rectEmitters, shading } = contexts[0]!;
		const setup: GatherSetup = {
			cells: cellsOf(scene),
			sources,
			sheetCount: drainSteps(gatherSheetsSteps(scene)).byPath.size,
			air: { fog, weather, rectEmitters } as GatherSetup['air'],
			seed,
			receivers: shading,
			surfaces: shading,
		};
		let tell = () => {};
		const from = performance.now();
		const held = tracer.gather({ scene, setup, keep: true, samples: sources.map(() => samples), onRoom: () => tell() });
		for (let i = 0; i < 3000 && !(held.helpers()[0]?.room! > 0) && !tracer.status().refused; i++) await new Promise((resolve) => setTimeout(resolve, 10));
		const [helper] = held.helpers();
		if (!helper) throw new Error(`no-gatherer: ${tracer.status().refused}`);
		const blocks: Promise<unknown>[] = [];
		const requests: GatherRequest[] = sources.flatMap((_, source) =>
			Array.from({ length: Math.ceil(setup.cells.count / 256) }, (_, i) => ({
				source,
				from: 256 * i,
				to: Math.min(setup.cells.count, 256 * (i + 1)),
				samples,
				batches: GATHER_BATCHES,
				batch: null,
				visit: 0,
			})),
		);
		for (const request of requests) {
			while (helper.room <= 0) await new Promise<void>((resolve) => (tell = resolve));
			blocks.push(helper.gather(request));
		}
		const refused = (await Promise.all(blocks)).filter((block) => !block).length;
		const planes = held.kept!()!;
		held.end();
		const notes = await planes.notes();
		const ms = performance.now() - from;
		const light = [];
		for (const s of sources.keys()) light.push(await planes.read(s));
		planes.letGo();
		return { refused, notes, light, ms, repair: tracer.status().repair };
	};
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
		let apart = 0;
		let lit = 0;
		for (const [s, light] of theirs.light.entries())
			for (let i = 0; i < light!.length; i++) {
				if (light![i] !== 0) lit++;
				if (light![i] !== mine.light[s]![i]) apart++;
			}
		const text = (notes: typeof mine.notes) => JSON.stringify(notes, (_, value) => (ArrayBuffer.isView(value) ? Array.from(value as Float64Array) : value));
		result.push({
			edit: name,
			...mine.repair,
			apart,
			lit,
			sameNotes: mine.notes !== null && text(mine.notes) === text(theirs.notes),
			refused: mine.refused + theirs.refused,
			ms: Math.round(mine.ms),
			freshMs: Math.round(theirs.ms),
		});
	}
	own.release();
	return result;
}
