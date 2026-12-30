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
import { spectralBundlePower } from '$lib/render/g4/wavelength-lanes';
import { drainSteps } from '$lib/render/optics/cooperative';
import { buildEastCohortScene, buildEastRig } from '../../../lib/render/g4/c2-fixture';

/** A cell of the reverse integral in the east cohort under its sun. */
const CELL = 71;
type Case = 'fresh' | 'whole' | 'refused' | 'late' | 'reflected' | 'unread' | 'stopped';
/** Light that U is given, by source: what samples carry, or the moments of the GPU. */
type Power = Record<string, number>;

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
	const power: Power = {};
	let moments = 0;
	/** Blocks that were given up while the GPU was still at them, and those that it has finished since. */
	const late = { asked: 0, done: 0 };
	const overdue: (() => void)[] = [];
	let tell = () => {};
	let held: ReturnType<ReturnType<typeof createGpuGatherTracer>['gather']> | null = null;
	const light: GatheredLight = drainSteps(
		createGatheredLightSteps({
			...input,
			onSample({ leafId, sourceId, incomingDirection, payload }) {
				told.push(JSON.stringify([leafId, sourceId, incomingDirection, payload]));
				power[sourceId] = (power[sourceId] ?? 0) + spectralBundlePower(payload as Parameters<typeof spectralBundlePower>[0]);
			},
			onMoments({ sourceId, moments: own }) {
				moments++;
				power[sourceId] = (power[sourceId] ?? 0) + own[3];
			},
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
						if (kind === 'stopped' && direct) return Promise.resolve(null);
						// Given up, and written by the GPU all the same: it is still at it when this thread has finished.
						if (kind === 'late' && direct) {
							late.asked++;
							overdue.push(() => void device.gather(request).then(() => late.done++));
							return Promise.resolve(null);
						}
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
	for (const write of overdue) write();
	return { light, held, told, power, late, moments: () => moments };
}

function apart(a: ArrayLike<number>, b: ArrayLike<number>): number {
	let [most, off] = [1e-30, 0];
	for (let i = 0; i < b.length; i++) {
		most = Math.max(most, Math.abs(b[i]!));
		off = Math.max(off, Math.abs(a[i]! - b[i]!));
	}
	return a.length === b.length ? off / most : Infinity;
}

const KINDS = ['whole', 'refused', 'late', 'reflected', 'unread', 'stopped'] as const;

export async function gatherFallback(samples: number, only?: string) {
	const device = (await openDevice())!;
	const results = [];
	// The second World moves the plinth, so that its sky light is partly copied from the first.
	for (const [edit, shift] of [['cold', 0], ['copied', 0.1]] as const) {
		const input = await world(shift);
		const fresh = await solve(input, createGpuGatherTracer({ device: async () => device }), samples, 'fresh');
		for (const kind of KINDS.filter((own) => !only || only.split(',').includes(own))) {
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
			// Of late blocks: how many the GPU still has when their light is wanted here.
			const pending = mine.late.asked - mine.late.done;
			if (kind !== 'late') await device.queue.onSubmittedWorkDone();
			const planes = mine.held!.kept!();
			const mixed = !mine.light.kept;
			let failures = 0;
			if (kind === 'unread') {
				// The planes of the second source cannot be read at first, after those of the first one were.
				const broken = { ...planes!, notes: () => planes!.notes(), read: (source: number) => (source === 1 ? Promise.resolve(null) : planes!.read(source)) };
				if (!(await mine.light.bringHere(broken)) && mine.light.away) failures++;
			}
			if (kind === 'stopped')
				for (let patience = 0; patience < 3; patience++) {
					let asked = 0;
					if (!(await mine.light.bringHere(planes, () => ++asked > patience)) && mine.light.away) failures++;
				}
			const brought = await mine.light.bringHere(planes);
			const pendingAfter = mine.late.asked - mine.late.done;
			if (kind === 'late') {
				for (let i = 0; i < 500 && mine.late.done < mine.late.asked; i++) await new Promise((resolve) => setTimeout(resolve, 10));
				await device.queue.onSubmittedWorkDone();
			}
			mine.held!.end();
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
					batches: apart(a.batches.sums, b.batches.sums),
					covariance: apart(a.covariance!.flat(), b.covariance!.flat()),
					shown: b.shown ? apart(a.shown!, b.shown) : 0,
					power: apart([mine.power[id] ?? 0], [fresh.power[id] ?? 0]),
				};
			});
			const { taken } = tracer.status().repair;
			results.push({
				edit,
				kind,
				mixed,
				brought,
				failures,
				late: { ...mine.late, pending, pendingAfter },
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

/** Has a device report an error that nobody caught. */
export const report = (device: unknown) =>
	(device as EventTarget).dispatchEvent(
		new (globalThis as unknown as { GPUUncapturedErrorEvent: new (type: string, init: { error: unknown }) => Event }).GPUUncapturedErrorEvent('uncapturederror', {
			error: new (globalThis as unknown as { GPUValidationError: new (message: string) => unknown }).GPUValidationError('injected'),
		}),
	);

/** An error that the GPU reports of nobody's work in particular, at three moments while its planes are read. */
export async function gatherFaulted(samples: number) {
	const input = await world(0);
	const results = [];
	for (const when of ['before the notes', 'after the notes', 'after the first source'] as const) {
		// A device of its own: what it reports stays with it.
		const device = (await openDevice())!;
		const tracer = createGpuGatherTracer({ device: async () => device });
		const mine = await solve(input, tracer, samples, 'whole');
		await device.queue.onSubmittedWorkDone();
		const planes = mine.held!.kept!()!;
		const fail = () => report(device);
		if (when === 'before the notes') fail();
		const brought = await mine.light.bringHere({
			...planes,
			async notes() {
				const notes = await planes.notes();
				if (when === 'after the notes') fail();
				return notes;
			},
			async read(source) {
				const plane = await planes.read(source);
				if (when === 'after the first source') fail();
				return plane;
			},
		});
		results.push({
			when,
			brought,
			away: mine.light.away,
			readable: input.sources.filter(({ sourceId }) => mine.light.read(sourceId) !== null).length,
			failed: planes.failed(),
			notes: (await planes.notes()) !== null,
			reads: (await Promise.all(input.sources.map((_, source) => planes.read(source)))).filter((plane) => plane !== null).length,
		});
		mine.held!.end();
		planes.letGo();
		tracer.release();
	}
	return results;
}

/**
 * The first source of one device is taken and the others do not come. Then its fault is told, or none,
 * and the light of a second, sound device is offered instead.
 */
export async function gatherReplaced(samples: number) {
	const input = await world(0);
	const results = [];
	for (const fault of [false, true]) {
		const runs = [];
		for (let i = 0; i < 2; i++) {
			const device = (await openDevice())!;
			const tracer = createGpuGatherTracer({ device: async () => device });
			const own = await solve(input, tracer, samples, 'whole');
			await device.queue.onSubmittedWorkDone();
			runs.push({ ...own, device, tracer, planes: own.held!.kept!()! });
		}
		const [first, second] = runs as [(typeof runs)[number], (typeof runs)[number]];
		let reads = 0;
		const tries = [
			await first.light.bringHere({
				...first.planes,
				read: async (source) => (source === 0 ? (reads++, first.planes.read(source)) : null),
			}),
		];
		if (fault) report(first.device);
		tries.push(await first.light.bringHere({ ...second.planes, notes: async () => null }));
		tries.push(await first.light.bringHere(second.planes));
		tries.push(await first.light.bringHere(second.planes));
		const whole = await second.light.bringHere(second.planes);
		let readable = 0;
		const same = input.sources.every(({ sourceId }) => {
			const [a, b] = [first.light.read(sourceId), second.light.read(sourceId)];
			if (a !== null) readable++;
			return a !== null && b !== null && a.batches.sums.every((value, i) => value === b.batches.sums[i]);
		});
		results.push({ fault, sources: input.sources.length, reads, tries, whole, same, readable, away: first.light.away });
		for (const { held, planes, tracer } of runs) {
			held!.end();
			planes.letGo();
			tracer.release();
		}
	}
	return results;
}
