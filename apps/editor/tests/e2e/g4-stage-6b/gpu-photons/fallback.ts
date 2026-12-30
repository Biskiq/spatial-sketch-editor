/**
 * Light that the GPU kept, with blocks that come back to this thread: each cell counts once, also
 * where the planes already hold it (cells of the reverse integral, cells copied from the World
 * before, and blocks that the GPU wrote after they were given up).
 */
import { admitForwardSources } from '$lib/render/g4/forward-source-admission';
import type { GatherRequest } from '$lib/render/g4/gather-block';
import { createGatheredLightSteps, GATHER_BATCHES, type GatheredLight, type GatherHelper } from '$lib/render/g4/gathered-light';
import { gatherSheetsSteps, isGatheredSource } from '$lib/render/g4/receiver-gather';
import { createGpuGatherTracer } from '$lib/render/gpu-photons/gather-tracer';
import { openDevice } from '$lib/render/gpu-view/device';
import { drainSteps } from '$lib/render/optics/cooperative';
import { buildEastCohortScene, buildEastRig } from '../../../lib/render/g4/c2-fixture';

/** A cell of the reverse integral in the east cohort under its sun. */
const CELL = 71;
type Case = 'fresh' | 'whole' | 'refused' | 'late' | 'reflected';

const covers = ({ from, to }: GatherRequest) => from <= CELL && CELL < to;

async function world(plinthShift: number) {
	const { scene } = await buildEastCohortScene({ plinthShift });
	const rig = buildEastRig(scene);
	const sky = admitForwardSources([{ kind: 'sky', sourceId: 'sky', field: { kind: 'uniform', radiance: [3, 4, 5] } }]).admitted[0]!;
	const sources = [rig.sun, sky].filter(isGatheredSource);
	return {
		ctx: { scene },
		mesh: rig.v1.mesh,
		bindings: rig.v1.patchBindings,
		leafPatchKeys: rig.v1.leafPatchKeys,
		sheets: drainSteps(gatherSheetsSteps(scene, sources)),
		sources,
		seed: 1,
		shadingByMaterialId: rig.shading,
		reflected: { sourceIds: new Set(['sun']), shading: rig.shading },
		deviceGather: true,
	};
}

async function solve(input: Awaited<ReturnType<typeof world>>, tracer: ReturnType<typeof createGpuGatherTracer>, samples: number, kind: Case) {
	const told: string[] = [];
	let moments = 0;
	let tell = () => {};
	let held: ReturnType<ReturnType<typeof createGpuGatherTracer>['gather']> | null = null;
	const light: GatheredLight = drainSteps(
		createGatheredLightSteps({
			...input,
			onSample: ({ leafId, sourceId, incomingDirection, payload }) => told.push(JSON.stringify([leafId, sourceId, incomingDirection, payload])),
			onMoments: () => moments++,
			helpers: () =>
				(held?.helpers() ?? []).map((device): GatherHelper => ({
					alone: true,
					get room() {
						return device.room;
					},
					gather(request) {
						const direct = request.batch === null && covers(request);
						if (kind === 'refused' && direct) return Promise.resolve(null);
						if (kind === 'reflected' && request.batch === 3) return Promise.resolve(null);
						// The GPU writes it all the same, and its answer is not waited for.
						if (kind === 'late' && direct) return device.gather(request).then(() => null);
						return device.gather(request);
					},
				})),
		}),
	);
	light.ask(GATHER_BATCHES, samples, { reflectedSamples: 2 });
	if (kind !== 'fresh') {
		held = tracer.gather({
			scene: input.ctx.scene,
			setup: light.setup,
			keep: true,
			samples: light.setup.sources.map(({ sourceId }) => light.samplesOf(sourceId)!.direct),
			onRoom: () => {
				light.share();
				tell();
			},
		});
		for (let i = 0; i < 3000 && !(held.helpers()[0]?.room! > 0) && !tracer.status().refused; i++) await new Promise((resolve) => setTimeout(resolve, 10));
		if (!(held.helpers()[0]?.room! > 0)) throw new Error(`no-gatherer: ${tracer.status().refused}`);
		light.share();
	}
	const steps = light.finishSteps();
	for (let step = steps.next(); !step.done; step = steps.next()) await (step.value ?? new Promise<void>((resolve) => ((tell = resolve), setTimeout(resolve, 5))));
	return { light, held, told, moments: () => moments };
}

function apart(a: ArrayLike<number>, b: ArrayLike<number>): number {
	let [most, off] = [1e-30, 0];
	for (let i = 0; i < b.length; i++) {
		most = Math.max(most, Math.abs(b[i]!));
		off = Math.max(off, Math.abs(a[i]! - b[i]!));
	}
	return a.length === b.length ? off / most : Infinity;
}

export async function gatherFallback(samples: number) {
	const device = (await openDevice())!;
	const results = [];
	// The second World moves the plinth, so that its sky light is partly copied from the first.
	for (const [edit, shift] of [['cold', 0], ['copied', 0.1]] as const) {
		const input = await world(shift);
		const fresh = await solve(input, createGpuGatherTracer({ device: async () => device }), samples, 'fresh');
		for (const kind of ['whole', 'refused', 'late', 'reflected'] as const) {
			const tracer = createGpuGatherTracer({ device: async () => device });
			if (edit === 'copied') {
				const first = await solve(await world(0), tracer, samples, 'whole');
				const planes = first.held!.kept!()!;
				first.held!.end();
				await planes.notes();
				planes.letGo();
				await device.queue.onSubmittedWorkDone();
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			const mine = await solve(input, tracer, samples, kind);
			await device.queue.onSubmittedWorkDone();
			const planes = mine.held!.kept!();
			mine.held!.end();
			const mixed = !mine.light.kept;
			const brought = await mine.light.bringHere(planes);
			planes?.letGo();
			const sources = mine.light.sourceIds.map((id) => {
				const [a, b] = [mine.light.read(id)!, fresh.light.read(id)!];
				const counts = (field: typeof a) => [field.evidence, ...[...field.sheetEvidence.keys()].sort().map((path) => field.sheetEvidence.get(path)!)].flatMap((batches) => batches.map((e) => e.positiveRoots));
				const totals = (field: typeof a) => field.evidence.map((e) => e.absoluteTotal);
				return {
					id,
					cell71: a.density[3 * CELL]!,
					cell71Fresh: b.density[3 * CELL]!,
					density: apart(a.density, b.density),
					flux: apart(a.flux, b.flux),
					counts: apart(counts(a), counts(b)),
					totals: apart(totals(a), totals(b)),
				};
			});
			const { taken } = tracer.status().repair;
			results.push({
				edit,
				kind,
				mixed,
				brought,
				taken,
				sources,
				told: mixed ? String([...mine.told].sort()) === String([...fresh.told].sort()) : null,
				moments: mine.moments(),
			});
			tracer.release();
		}
	}
	return results;
}
